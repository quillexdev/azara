// C5 to C7: a whole period of a token that 25 wallets hold and move. The suite notes every balance
// while it happens, because the public RPCs forget old states within the hour.
import { proofFor, computeEpoch, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { epochResponse } from "@azara/protocol/api";
import type { PayoutsResponse } from "@azara/protocol/api";
import { pause } from "@azara/shared";
import { encodeFunctionData, erc20Abi, multicall3Abi, parseAbiItem } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { lowercase } from "../../context.ts";
import { creationCode } from "../../contracts/build.ts";
import { must, mustEqual, present } from "../check.ts";
import { createDistributor, HOLDER_POOL, holderRules, mintAbi, NOBODY, payIn, publishRules, readPayouts, untilOpen } from "../distributors.ts";
import type { Notes, Scenario } from "../runner.ts";
import { TEST_NETWORKS } from "../runner.ts";
import { computeShares } from "../shares.ts";
import type { Balances, Shares } from "../shares.ts";
import { patiently } from "../wallets.ts";
import type { Wallet } from "../wallets.ts";
import type { World } from "../world.ts";
import type { ChainWorld } from "./shared.ts";

const TOKEN = 10n ** 18n;
const transferEvent = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

export type HoldersRun = {
  distributor: Address;
  token: Address;
  epoch: { startBlock: bigint; endBlock: bigint; total: bigint; root: Hex; dataHash: Hex };
  /** What this suite computed, and what Azara published. */
  own: Shares;
  payouts: PayoutsResponse["items"];
  /** The exchange that the rules leave out. */
  exchange: Address;
  /** Somebody with so few tokens that the payout would be too small. */
  crumbs: Address;
  /** Who bought at the last moment, what, and in which block. */
  buyer: { address: Address; amount: bigint; block: bigint };
  /** Before the first and after the last transfer. */
  first: Balances;
  last: Balances;
  transfers: number;
  transactions: Hex[];
};

/** A number below `limit`. Which ones come out doesn't matter, everything that happens is noted. */
const below = (limit: number) => Math.floor(Math.random() * limit);

function pick<T>(items: readonly T[]): T {
  return present(items[below(items.length)], "there is nothing to pick from");
}

export async function observeHolders(world: World): Promise<HoldersRun> {
  const { api, builds, client, link, minter, pace, period, signal, wallets, watch } = world;
  const transactions: Hex[] = [];
  const notes: Notes = { transaction: (hash) => void transactions.push(hash), evidence: () => undefined };
  const exchange = present(wallets.at(-1), "there is no wallet for the exchange");
  const holders = wallets.slice(0, -1);
  const [buyer, crumbs] = [lowercase(privateKeyToAddress(generatePrivateKey())), lowercase(privateKeyToAddress(generatePrivateKey()))];

  const token = await minter.deploy(creationCode(builds.contracts.StagingToken, [minter.address]));
  await shareOut(world, token, new Map([
    ...holders.map(({ address }) => [address, TOKEN * BigInt(100 + below(900))] as const),
    [exchange.address, 100_000n * TOKEN],
    [NOBODY, 5_000n * TOKEN],
    [crumbs, TOKEN],
  ]));
  const policy = holderRules(world, token, [exchange.address, NOBODY]);
  const policyHash = await publishRules(world, policy);
  const startAt = (await client.getBlock()).timestamp + pace.headStart;
  const periodEnd = startAt + period;
  const issuer = world.nextIssuer();
  const { address: distributor } = await createDistributor(world, notes, { issuer, policyHash, startAt });

  const targets = [...wallets.map(({ address }) => address), NOBODY, distributor];
  const accounts = [...targets, buyer, crumbs];
  const noted = new Map<bigint, Promise<Balances>>();
  /** Asks the token for every balance at the end of a block. */
  const noteBalances = (block: bigint): Promise<Balances> => {
    const known = noted.get(block);
    if (known !== undefined) return known;
    const reading = patiently(signal, async () => {
      const balances = await client.multicall({
        allowFailure: false, batchSize: 0, blockNumber: block,
        contracts: accounts.map((account) => ({ abi: erc20Abi, address: token, functionName: "balanceOf", args: [account] }) as const),
      });
      return { block, of: new Map(accounts.map((account, i) => [account, balances[i] ?? 0n])) };
    });
    noted.set(block, reading);
    return reading;
  };
  const transfer = async (from: Wallet, to: Address, amount: bigint, beforeSending?: () => Promise<void>): Promise<bigint> => {
    const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });
    const { blockNumber, transactionHash } = await from.send({ to: token, data }, beforeSending);
    transactions.push(transactionHash);
    await noteBalances(blockNumber);
    return blockNumber;
  };
  await noteBalances(link.height);
  await payIn(notes, issuer, distributor, HOLDER_POOL);

  // Everybody sends something to somebody at some moment of the period, some of them twice. One
  // of them sends to the distributor itself, which then holds the token that it pays for.
  const times = Array.from({ length: Math.floor(holders.length * 1.5) }, (_, i) => ({
    from: present(holders[i % holders.length], "there are no holders"),
    to: i === 0 ? distributor : null,
    at: startAt + BigInt(below(Number(period) - Number(pace.headStart) / 2)),
  }));
  const moves = times.map(async ({ from, to, at }) => {
    await watch.untilTime(at);
    const target = to ?? pick(targets.filter((account) => account !== from.address));
    // Less than a tenth of what it has, so that a second transfer always works.
    await transfer(from, target, TOKEN + BigInt(below(8 * 10 ** 6)) * 10n ** 12n);
  });
  const amount = 10_000n * TOKEN;
  const lastMoment = async () => {
    const moment = periodEnd - pace.lastMoment;
    await watch.untilTime(moment - 10n);
    while ((await client.getBlock()).timestamp < moment) await pause(100, signal);
  };
  const [block] = await Promise.all([transfer(exchange, buyer, amount, lastMoment), ...moves]);

  const { id, total } = await untilOpen(world, distributor);
  const shown = await api.until(`/v1/distributors/${distributor}/epochs/${id}`, epochResponse, "the epoch is open", (answer) => answer.status === "open" && answer);
  const [startBlock, endBlock] = [BigInt(shown.startBlock), BigInt(shown.endBlock)];
  await checkWindow(world, { startBlock, endBlock, periodStart: startAt, periodEnd });
  must(block < endBlock, `the purchase of the last moment came too late, in block ${block} of a period that ended with block ${endBlock}`);

  const balances = (await Promise.all(noted.values())).sort((a, b) => (a.block < b.block ? -1 : 1));
  const [first, last] = [present(balances[0], "no balance was noted"), present(balances.at(-1), "no balance was noted")];
  // The notes are only complete when the token had no transfer in any other block.
  const logs = await patiently(signal, () => client.getLogs({ address: token, event: transferEvent, fromBlock: first.block + 1n, toBlock: endBlock - 1n }));
  const unseen = logs.filter(({ blockNumber }) => !noted.has(blockNumber));
  mustEqual("the number of transfers that nobody noted", unseen.length, 0);
  const own = computeShares({
    startBlock, endBlock, balances, pool: HOLDER_POOL, minAmount: BigInt(policy.minAmount), excluded: [ZERO_ADDRESS, distributor, exchange.address, NOBODY],
  });
  return {
    distributor, token, own, first, last, transactions, transfers: logs.length,
    epoch: { startBlock, endBlock, total, root: shown.root, dataHash: shown.dataHash },
    payouts: await readPayouts(world, distributor, id),
    exchange: exchange.address, crumbs,
    buyer: { address: buyer, amount, block },
  };
}

/** Makes the tokens and gives everybody their part, in two transactions instead of one for each. */
async function shareOut({ client, minter }: World, token: Address, parts: ReadonlyMap<Address, bigint>): Promise<void> {
  const multicall = lowercase(present(client.chain?.contracts?.multicall3, "this chain has no Multicall3").address);
  const all = [...parts.values()].reduce((sum, amount) => sum + amount, 0n);
  await minter.send({ to: token, data: encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [multicall, all] }) });
  const calls = [...parts].map(([account, amount]) => ({
    target: token, allowFailure: false, callData: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [account, amount] }),
  }));
  await minter.send({ to: multicall, data: encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [calls] }) });
}

/** Both ends of a window are the first blocks at or after a time. */
async function checkWindow(
  { client, signal }: World, { startBlock, endBlock, periodStart, periodEnd }: Record<"startBlock" | "endBlock" | "periodStart" | "periodEnd", bigint>,
): Promise<void> {
  for (const [block, time] of [[startBlock, periodStart], [endBlock, periodEnd]] as const) {
    const [before, first] = await patiently(signal, () =>
      Promise.all([client.getBlock({ blockNumber: block - 1n }), client.getBlock({ blockNumber: block })]),
    );
    must(before.timestamp < time && first.timestamp >= time, `block ${block} is not the first one at ${time} or later`);
  }
}

/** C5 */
async function compareShares({ holders, api, client, signal, stranger }: ChainWorld, { evidence, transaction }: Notes): Promise<void> {
  const { distributor, token, epoch, own, crumbs, payouts, transfers, transactions } = await holders();
  transactions.forEach(transaction);
  const byAccount = <T extends { account: string }>(items: T[]) => items.sort((a, b) => (a.account < b.account ? -1 : 1));
  const computed = byAccount([...own].map(([account, { weight, amount }]) => ({ account, weight: String(weight), amount: String(amount) })));
  mustEqual("the published shares", byAccount(payouts.map(({ account, weight, amount }) => ({ account, weight, amount }))), computed);
  must(!own.has(crumbs), "the account with very few tokens gets a payout, so this doesn't show that small ones are left out");
  const total = [...own.values()].reduce((sum, { amount }) => sum + amount, 0n);
  mustEqual("the total on chain", epoch.total, total);

  // The contract accepts a claim only when its root holds exactly this amount for this account.
  const ledger = new Uint8Array(await (await api.request(`/v1/ledgers/${epoch.dataHash}`)).arrayBuffer());
  const { tree } = computeEpoch(ledger);
  const calls = [...own].map(([account, { amount }]) => ({
    target: distributor, allowFailure: false,
    callData: encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [1n, account, amount, proofFor(tree, account)] }),
  }));
  const multicall = present(client.chain?.contracts?.multicall3, "this chain has no Multicall3").address;
  await patiently(signal, () =>
    client.call({ account: stranger.address, to: multicall, data: encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [calls] }) }),
  );
  evidence({ distributor, token, blocks: epoch.endBlock - epoch.startBlock, transfers, recipients: own.size, tooSmall: crumbs, total, root: epoch.root });
}

/** C6 */
async function payForTimeHeld({ holders }: ChainWorld, { evidence }: Notes): Promise<void> {
  const { epoch: { startBlock, endBlock }, buyer, own, payouts, distributor } = await holders();
  const held = endBlock - buyer.block;
  const published = payouts.find(({ account }) => account === buyer.address);
  mustEqual("the weight of the purchase", published?.weight, String(buyer.amount * held));
  mustEqual("the payout of the buyer", published?.amount, String(own.get(buyer.address)?.amount));
  must(held * 20n <= endBlock - startBlock, `the buyer held the tokens for ${held} of ${endBlock - startBlock} blocks, which is not the last moment`);
  const largest = [...own].sort(([, a], [, b]) => (a.weight < b.weight ? 1 : -1))[0];
  evidence({
    distributor, buyer: buyer.address, bought: buyer.amount, heldBlocks: held, ofBlocks: endBlock - startBlock,
    payout: published?.amount, largestPayout: largest?.[1].amount,
  });
}

/** C7 */
async function leaveOutExcluded({ holders, api }: ChainWorld, { evidence }: Notes): Promise<void> {
  const { distributor, exchange, payouts, first, last } = await holders();
  for (const [name, account] of Object.entries({ exchange, burn: NOBODY, distributor, zero: ZERO_ADDRESS })) {
    must(!payouts.some((payout) => payout.account === account), `${name} has a payout`);
    const answer = await api.refusal(`/v1/distributors/${distributor}/epochs/1/proof/${account}`);
    mustEqual(`the answer to a question for the proof of ${name}`, answer, "PAYOUT_NOT_FOUND");
    if (account === ZERO_ADDRESS) continue;
    const held = last.of.get(account) ?? 0n;
    must(held > 0n, `${name} held no tokens, so this shows nothing`);
    evidence({ [name]: { account, before: first.of.get(account), after: held } });
  }
}

export const HOLDERS: readonly Scenario<ChainWorld>[] = [
  { id: "C5", title: "Pay 25 holders of a token exactly what this suite computes on its own", environments: TEST_NETWORKS, run: compareShares },
  { id: "C6", title: "Buy a lot right before the period ends and get paid for its last blocks only", environments: TEST_NETWORKS, run: payForTimeHeld },
  { id: "C7", title: "Leave out the exchange, burned tokens and the distributor itself", environments: TEST_NETWORKS, run: leaveOutExcluded },
];
