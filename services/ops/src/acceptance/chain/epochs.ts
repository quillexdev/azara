// What issuers and recipients do every day: create a distributor, pay in, and claim what the
// services have computed without any help.
import { Explorer } from "@azara/chain/explorer";
import { computeEpoch, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi, factoryAbi } from "@azara/protocol/abi";
import { accountPayoutsResponse, distributorResponse, distributorsResponse, epochResponse, fundingsResponse } from "@azara/protocol/api";
import { pause } from "@azara/shared";
import { encodeFunctionData, multicall3Abi, parseAbi, parseEventLogs } from "viem";
import type { TransactionReceipt } from "viem";
import { lowercase } from "../../context.ts";
import { creationCode } from "../../contracts/build.ts";
import { must, mustEqual, present } from "../check.ts";
import {
  createDistributor, fixedRules, gained, HOUR, mustRefuse, payIn, POOL, prepareClaim, publishRules, readPayouts, splitPool, startPaying, untilOpen,
  untilProposed, untilSafe,
} from "../distributors.ts";
import { Skipped, TEST_NETWORKS } from "../runner.ts";
import type { Notes } from "../runner.ts";
import { patiently, readNow } from "../wallets.ts";
import { recipientOf } from "./shared.ts";
import type { ChainScenario, ChainWorld } from "./shared.ts";

const MOST_SECONDS_TO_PROPOSE = 180n;
const EPOCHS_AT_ONCE = 5;
/** The indexer hands a source in again after 2, 10 and 60 minutes. */
const VERIFIED_WITHIN_MS = 80 * 60_000;

const payAbi = parseAbi(["function pay(address to) payable"]);
const executeAbi = parseAbi(["function execute(address target, bytes data) returns (bytes)"]);

/** C1 */
async function createAndCompare(world: ChainWorld, notes: Notes): Promise<void> {
  const { api, client, config, limits, operators, period, signal } = world;
  const [{ policy }, { address, receipt, terms }] = await Promise.all([world.fiveShares(), world.resting()]);
  notes.transaction(receipt.transactionHash);
  notes.evidence({ distributor: address });
  const [event] = parseEventLogs({ abi: factoryAbi, eventName: "DistributorCreated", logs: receipt.logs });
  const { distributor, owner, asset, creator, ...others } = present(event, "the factory announced no distributor").args;
  mustEqual("the event", { distributor: lowercase(distributor), owner: lowercase(owner), asset: lowercase(asset), creator: lowercase(creator), ...others }, {
    distributor: address, creator: terms.owner, ...terms,
  });

  const { asOfBlock, asOfTime, sourceVerified, ...shown } =
    await api.until(`/v1/distributors/${address}`, distributorResponse, "the new distributor exists", (answer) => answer);
  const { timestamp } = await patiently(signal, () => client.getBlock({ blockNumber: receipt.blockNumber }));
  const { maxPool, ...ether } = present(config.assets.find((known) => known.address === ZERO_ADDRESS), "ETH is not supported");
  mustEqual("the distributor in the API", shown, {
    address, factory: config.factory, owner: terms.owner, pendingOwner: null, asset: ether, profile: null, profileNonce: "1",
    operators: { ...operators, azara: true, retired: false },
    reviewPeriod: Number(terms.reviewPeriod), claimWindow: Number(terms.claimWindow),
    roleDelay: Number(limits.roleDelay), staleAfter: Number(limits.staleAfter), startAt: Number(terms.startAt),
    policyHash: terms.policyHash, policy, recipients: { kind: "fixed", count: policy.shares.length }, pendingPolicy: null, pendingOperators: null,
    totals: { received: "0", claimed: "0", waiting: "0", available: "0" },
    nextEpoch: {
      periodStart: Number(terms.startAt), periodEnd: Number(terms.startAt + period), periodsCovered: 1, pool: "0", minPool: policy.minPool, belowMinimum: true,
      rolledOver: null,
    },
    hold: null, indexing: null, splitters: [], epochCount: 0, maxPool: String(maxPool),
    createdAt: Number(timestamp), createdTx: receipt.transactionHash,
  });
  const { items } = await api.get(`/v1/distributors?owner=${terms.owner}&limit=100`, distributorsResponse);
  must(items.some((item) => item.address === address), "the list of its owner doesn't have the distributor");
}

/** C2 */
async function payInBothWays(world: ChainWorld, notes: Notes): Promise<void> {
  const { api, builds, client } = world;
  const { hash } = await world.fiveShares();
  const issuer = world.nextIssuer();
  const { timestamp } = await client.getBlock();
  const { address } = await createDistributor(world, notes, { issuer, policyHash: hash, startAt: timestamp + HOUR });
  const payer = await issuer.deploy(creationCode(builds.contracts.LegacyPayer, []));
  const byContract = POOL / 3n;
  const data = encodeFunctionData({ abi: payAbi, functionName: "pay", args: [address] });
  const receipts = [await payIn(notes, issuer, address, POOL), await issuer.send({ to: payer, data, value: byContract })];
  const events = parseEventLogs({ abi: distributorAbi, eventName: "Funded", logs: receipts.flatMap(({ logs }) => logs) });
  mustEqual("the events", events.map(({ args }) => ({ from: lowercase(args.from), amount: args.amount })), [
    { from: issuer.address, amount: POOL }, { from: payer, amount: byContract },
  ]);

  const items = await api.until(`/v1/distributors/${address}/fundings`, fundingsResponse, "both payments have arrived", (answer) => answer.items.length === 2 && answer.items);
  mustEqual("the payments in the API", items.map(({ from, amount, splitter, txHash }) => ({ from, amount, splitter, txHash })), [
    { from: payer, amount: String(byContract), splitter: null, txHash: receipts[1]?.transactionHash },
    { from: issuer.address, amount: String(POOL), splitter: null, txHash: receipts[0]?.transactionHash },
  ]);
  const { totals } = await api.get(`/v1/distributors/${address}`, distributorResponse);
  mustEqual("the totals", totals, { received: String(POOL + byContract), claimed: "0", waiting: "0", available: String(POOL + byContract) });
  notes.evidence({ received: totals.received, legacyPayer: payer });
}

/** C3 */
async function payOutOnItsOwn(world: ChainWorld, notes: Notes): Promise<void> {
  const { api, client, limits, link, operators, period, signal } = world;
  const { policy, hash } = await world.fiveShares();
  const { address, startAt } = await startPaying(world, notes, hash);
  const safeAt = await untilSafe(world, startAt + period);
  const { proposedAt } = await untilProposed(world, address);
  must(proposedAt <= safeAt + MOST_SECONDS_TO_PROPOSE, `the epoch was proposed ${proposedAt - safeAt} seconds after its period was safe`);
  const opened = await untilOpen(world, address);

  const epoch = await readNow(link, (blockNumber) => client.readContract({ abi: distributorAbi, address, functionName: "epoch", args: [1n], blockNumber }));
  mustEqual("the period", [epoch.periodStart, epoch.periodEnd], [startAt, startAt + period]);
  mustEqual("the claim window", epoch.expiresAt - epoch.claimableAt, HOUR);
  const shown = await api.until(`/v1/distributors/${address}/epochs/1`, epochResponse, "epoch 1 is open", (answer) => answer.status === "open" && answer);
  mustEqual("the epoch in the API", {
    root: shown.root, dataHash: shown.dataHash, total: shown.total, pool: shown.pool, dust: shown.dust, periodsCovered: shown.periodsCovered,
    recipients: shown.recipients, verdict: shown.review?.verdict,
  }, {
    root: epoch.root, dataHash: epoch.dataHash, total: String(epoch.total), pool: String(POOL), dust: String(POOL - epoch.total), periodsCovered: 1,
    recipients: policy.shares.length, verdict: "attested",
  });
  const failed = shown.review?.checks.filter(({ passed }) => !passed);
  mustEqual("the checks of the attester that failed", failed, []);

  const [proposal, confirmation] = await Promise.all([shown.tx.propose, shown.tx.attest].map((tx) => {
    notes.transaction(present(tx, "a transaction is missing"));
    return patiently(signal, () => client.getTransactionReceipt({ hash: present(tx, "a transaction is missing") }));
  }));
  mustEqual("who proposed and who confirmed", { publisher: lowercase(proposal?.from ?? ""), attester: lowercase(confirmation?.from ?? "") }, operators);
  const attestedIn = present(confirmation, "nobody confirmed the epoch").blockNumber;
  const attested = await patiently(signal, () => client.getBlock({ blockNumber: attestedIn }));
  mustEqual("the time for a review", epoch.claimableAt - attested.timestamp, limits.minReviewPeriod);

  // Anybody can do this with what is public.
  mustEqual("where the ledger is", shown.dataUri, `${api.url}/v1/ledgers/${epoch.dataHash}`);
  const ledger = new Uint8Array(await (await api.request(`/v1/ledgers/${epoch.dataHash}`)).arrayBuffer());
  const again = computeEpoch(ledger);
  mustEqual("what the public ledger gives", { root: again.root, dataHash: again.dataHash, total: again.total }, {
    root: opened.root, dataHash: opened.dataHash, total: opened.total,
  });
  mustEqual("the payouts", new Map(again.payouts.map(({ account, amount }) => [account, amount])), splitPool(POOL, policy));
  notes.evidence({
    proposedAfterSeconds: proposedAt - safeAt, attestedAfterSeconds: attested.timestamp - proposedAt, root: opened.root,
    checks: shown.review?.checks.map(({ id }) => id),
  });
}

/** C4 */
async function claimInEveryWay(world: ChainWorld, notes: Notes): Promise<void> {
  const { api, client, stranger } = world;
  const { policy, hash } = await world.fiveShares();
  const opened = await Promise.all(Array.from({ length: EPOCHS_AT_ONCE }, async () => {
    const { address } = await startPaying(world, notes, hash);
    await untilOpen(world, address);
    return address;
  }));
  const wanted = splitPool(POOL, policy);
  const amountOf = (account: Address) => present(wanted.get(account), `${account} has no share`);
  const first = present(opened[0], "nothing has opened");
  const [self, other, everything] = [recipientOf(world, 0), recipientOf(world, 1), recipientOf(world, 2)];
  const expectGain = async (account: Address, receipt: TransactionReceipt, amount: bigint) => {
    notes.transaction(receipt.transactionHash);
    mustEqual(`what ${account} got`, await gained(world, account, receipt), amount);
  };

  const own = await prepareClaim(world, first, 1n, self.address);
  await expectGain(self.address, await self.send(own.call), amountOf(self.address));
  await mustRefuse(world, self.address, own.call, "AlreadyClaimed");
  const foreign = await prepareClaim(world, first, 1n, other.address);
  await expectGain(other.address, await stranger.send(foreign.call), amountOf(other.address));

  // What the button "Claim all" does: every claim of this account in one transaction.
  const { address } = everything;
  const waiting = await api.until(`/v1/accounts/${address}/payouts?status=claimable&limit=100`, accountPayoutsResponse, `all ${EPOCHS_AT_ONCE} payouts are ready`, ({ items }) => {
    const ready = items.filter(({ distributor }) => opened.includes(distributor));
    return ready.length === EPOCHS_AT_ONCE && ready;
  });
  const calls = waiting.map(({ distributor, epochId, amount, proof }) => ({
    target: distributor, allowFailure: false,
    callData: encodeFunctionData({
      abi: distributorAbi, functionName: "claim", args: [BigInt(epochId), address, BigInt(amount), present(proof, "a payout has no proof")],
    }),
  }));
  const multicall = present(client.chain?.contracts?.multicall3, "this chain has no Multicall3").address;
  const receipt = await everything.send({ to: multicall, data: encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [calls] }) });
  await expectGain(address, receipt, BigInt(EPOCHS_AT_ONCE) * amountOf(address));
  mustEqual("the number of claims in it", parseEventLogs({ abi: distributorAbi, eventName: "Claimed", logs: receipt.logs }).length, EPOCHS_AT_ONCE);
  await api.until(`/v1/accounts/${address}/payouts?status=claimed&limit=100`, accountPayoutsResponse, "all of them are claimed", ({ items }) =>
    items.filter(({ distributor, claim }) => opened.includes(distributor) && claim?.txHash === receipt.transactionHash).length === EPOCHS_AT_ONCE,
  );
  notes.evidence({ distributors: opened, claimedAtOnce: String(BigInt(EPOCHS_AT_ONCE) * amountOf(address)) });
}

/** C13 */
async function payOutDollars(world: ChainWorld, notes: Notes): Promise<void> {
  const { api, client, dollar, link, stranger } = world;
  const { policy, hash } = await world.dollarShares();
  // 1,000.000001 dollars for three accounts leave two of the smallest units over.
  const pool = 1_000_000_001n;
  const { address } = await startPaying(world, notes, hash, { asset: dollar.address, pool });
  const { total } = await untilOpen(world, address);
  const payouts = await readPayouts(world, address, 1n);
  mustEqual("the payouts", new Map(payouts.map(({ account, amount }) => [account, BigInt(amount)])), splitPool(pool, policy));
  mustEqual("every payout", payouts.map(({ amount }) => amount), ["333333333", "333333333", "333333333"]);
  mustEqual("the total", total, 999_999_999n);
  const { dust, asset } = await api.get(`/v1/distributors/${address}/epochs/1`, epochResponse);
  mustEqual("what is left over", { dust, decimals: asset.decimals }, { dust: "2", decimals: 6 });
  const available = await readNow(link, (blockNumber) => client.readContract({ abi: distributorAbi, address, functionName: "available", blockNumber }));
  mustEqual("what the next epoch can use", available, 2n);

  const account = recipientOf(world, 0).address;
  const { amount, call } = await prepareClaim(world, address, 1n, account);
  const receipt = await stranger.send(call);
  notes.transaction(receipt.transactionHash);
  mustEqual("what arrived", await gained(world, account, receipt, dollar.address), amount);
  notes.evidence({ asset: dollar.symbol, pool, total, dust });
}

/** C15 */
async function payContractThatRefuses(world: ChainWorld, notes: Notes): Promise<void> {
  const { api, builds, client, link, stranger } = world;
  const owner = world.nextIssuer();
  const contract = await owner.deploy(creationCode(builds.contracts.RejectingWallet, [owner.address]));
  const rules = fixedRules(world, [{ account: contract, share: 1n }, { account: recipientOf(world, 0).address, share: 1n }]);
  const { address } = await startPaying(world, notes, await publishRules(world, rules));
  await untilOpen(world, address);

  const { amount, proof, call } = await prepareClaim(world, address, 1n, contract);
  await mustRefuse(world, stranger.address, call, "TransferFailed");
  const hasClaimed = await readNow(link, (blockNumber) =>
    client.readContract({ abi: distributorAbi, address, functionName: "hasClaimed", args: [1n, contract], blockNumber }),
  );
  mustEqual("whether it counts as claimed", hasClaimed, false);
  const target = recipientOf(world, 4).address;
  const claimTo = encodeFunctionData({ abi: distributorAbi, functionName: "claimTo", args: [1n, amount, proof, target] });
  const receipt = await owner.send({ to: contract, data: encodeFunctionData({ abi: executeAbi, functionName: "execute", args: [address, claimTo] }) });
  notes.transaction(receipt.transactionHash);
  mustEqual("what arrived", await gained(world, target, receipt), amount);
  await api.until(`/v1/accounts/${contract}/payouts`, accountPayoutsResponse, "the payout went to the other account", ({ items }) =>
    items[0]?.status === "claimed" && items[0].claim?.sentTo === target,
  );
  notes.evidence({ contract, sentTo: target, amount });
}

/** C16 */
async function capThePool(world: ChainWorld, notes: Notes): Promise<void> {
  const { api, dollar } = world;
  const { hash } = await world.dollarShares();
  const paid = dollar.maxPool + 2_000_000_000n;
  const { address } = await startPaying(world, notes, hash, { asset: dollar.address, pool: paid });
  const first = await untilProposed(world, address);
  const poolOf = async (id: number) =>
    BigInt((await api.until(`/v1/distributors/${address}/epochs/${id}`, epochResponse, `epoch ${id} exists`, (answer) => answer)).pool);
  mustEqual("the first pool", await poolOf(1), dollar.maxPool);
  const second = await untilProposed(world, address, 2n);
  mustEqual("the second pool", await poolOf(2), paid - first.total);
  mustEqual("the start of the second period", second.periodStart, first.periodEnd);
  notes.evidence({ paid, limit: dollar.maxPool, first: first.total, second: second.total });
}

/** C17 */
async function publishSources(world: ChainWorld, notes: Notes): Promise<void> {
  const { config, signal } = world;
  if (config.explorerApiUrl === null) throw new Skipped("this network has no explorer");
  const explorer = new Explorer(config.explorerApiUrl);
  const [resting, splitting] = await Promise.all([world.resting(), world.splitting()]);
  const wanted: Record<string, Address> = {
    factory: config.factory, distributor: resting.address, secondDistributor: splitting.address, splitter: present(splitting.splitter, "there is no splitter"),
  };
  const deadline = Date.now() + VERIFIED_WITHIN_MS;
  for (const [name, address] of Object.entries(wanted)) {
    while (!(await patiently(signal, () => explorer.isVerified(address)))) {
      must(Date.now() < deadline, `the explorer doesn't show the source of the ${name} ${address}`);
      await pause(15_000, signal);
      signal.throwIfAborted();
    }
    notes.evidence({ [name]: `${config.explorerUrl ?? ""}/address/${address}` });
  }
}

export const EPOCHS: readonly ChainScenario[] = [
  { id: "C1", title: "Create a distributor for ETH with five fixed shares", environments: TEST_NETWORKS, run: createAndCompare },
  { id: "C2", title: "Pay in with a plain transfer and through a contract that passes on 2,300 gas", environments: TEST_NETWORKS, run: payInBothWays },
  { id: "C3", title: "Propose, confirm, review and open an epoch without anybody's help", environments: TEST_NETWORKS, run: payOutOnItsOwn },
  { id: "C4", title: "Claim for oneself, for somebody else, and five epochs at once", environments: TEST_NETWORKS, run: claimInEveryWay },
  { id: "C13", title: "Pay out a token with six decimals and round every payout down", environments: TEST_NETWORKS, run: payOutDollars },
  { id: "C15", title: "Pay a contract that refuses ETH", environments: TEST_NETWORKS, run: payContractThatRefuses },
  { id: "C16", title: "Cap a pool at the limit and pay the rest in the next epoch", environments: TEST_NETWORKS, run: capThePool },
  { id: "C17", title: "Show the sources of the factory, two distributors and a splitter in the explorer", environments: ["staging"], run: publishSources },
];

