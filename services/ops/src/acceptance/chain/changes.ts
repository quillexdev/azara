// What happens when something doesn't go the usual way: an issuer stops an epoch, there is too
// little to pay out, nobody claims, or the rules, the operators or the revenue take another path.
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi, splitterAbi } from "@azara/protocol/abi";
import { acceptedResponse, distributorResponse, epochResponse, fundingsResponse, SIGNATURE_TYPES, signatureDomain } from "@azara/protocol/api";
import { encodeFunctionData, parseEventLogs } from "viem";
import { lowercase } from "../../context.ts";
import { must, mustEqual, present } from "../check.ts";
import {
  countEpochs, fixedRules, gained, mustRefuse, payIn, POOL, prepareClaim, publishRules, readPayouts, startPaying, stayQuiet, untilOpen, untilProposed, untilSafe,
} from "../distributors.ts";
import { TEST_NETWORKS } from "../runner.ts";
import type { Notes } from "../runner.ts";
import { patiently, readNow } from "../wallets.ts";
import { recipientOf, SHARE_BPS } from "./shared.ts";
import type { ChainScenario, ChainWorld } from "./shared.ts";

/** Enough to stop an epoch in the middle of its review. */
const REVIEW_SECONDS = 60n;

const page = (address: Address) => `/v1/distributors/${address}`;

/** Claims for somebody and checks what arrives. */
async function claimFor(world: ChainWorld, notes: Notes, distributor: Address, id: bigint, account: Address): Promise<bigint> {
  const { amount, call } = await prepareClaim(world, distributor, id, account);
  const receipt = await world.stranger.send(call);
  notes.transaction(receipt.transactionHash);
  mustEqual(`what ${account} got`, await gained(world, account, receipt), amount);
  return amount;
}

/** C8 */
async function stopAndProposeAgain(world: ChainWorld, notes: Notes): Promise<void> {
  const { api, client, config, limits, link, period, watch } = world;
  const { hash } = await world.fiveShares();
  const reviewPeriod = limits.minReviewPeriod > REVIEW_SECONDS ? limits.minReviewPeriod : REVIEW_SECONDS;
  const { address, issuer, startAt } = await startPaying(world, notes, hash, { reviewPeriod });
  const first = await watch.until(address, "epoch 1 is in review", ({ last }) => last?.id === 1n && last.status === "Review" && last);
  const stopped = await issuer.send({ to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "cancel", args: [1n] }) });
  notes.transaction(stopped.transactionHash);
  const reserved = await readNow(link, (blockNumber) => client.readContract({ abi: distributorAbi, address, functionName: "reserved", blockNumber }));
  mustEqual("what the epochs still owe", reserved, 0n);

  const hold = await api.until(page(address), distributorResponse, "the period waits for its issuer", (answer) => answer.hold);
  mustEqual("why it waits", hold, { code: "CANCELLED_BY_ISSUER", periodStart: Number(startAt), epochId: 1 });
  const { cancelledBy } = await api.get(`${page(address)}/epochs/1`, epochResponse);
  mustEqual("who stopped it", cancelledBy, "issuer");

  // The button "Propose again" asks the issuer for this signature.
  const deadline = BigInt(Math.floor(Date.now() / 1_000) + 300);
  const signature = await issuer.account.signTypedData({
    domain: signatureDomain(config.chainId, address), types: SIGNATURE_TYPES, primaryType: "Retry", message: { periodStart: startAt, nonce: 1n, deadline },
  });
  await api.post(`${page(address)}/retry`, { periodStart: Number(startAt), nonce: "1", deadline: Number(deadline), signature }, acceptedResponse);
  const second = await untilOpen(world, address, 2n);
  mustEqual("the start of the period", second.periodStart, first.periodStart);
  // Another period may have ended by now, and then the new epoch covers both.
  must(second.periodEnd >= first.periodEnd && (second.periodEnd - startAt) % period === 0n, `the period ends at ${second.periodEnd}, not at ${first.periodEnd}`);
  const claimed = await claimFor(world, notes, address, 2n, recipientOf(world, 4).address);
  notes.evidence({ stoppedEpoch: 1, newEpoch: second.id, periodStart: startAt, claimed });
}

/** C9 */
async function waitForEnoughMoney(world: ChainWorld, notes: Notes): Promise<void> {
  const { api, period } = world;
  const account = recipientOf(world, 3).address;
  const hash = await publishRules(world, fixedRules(world, [{ account, share: 1n }], { minPool: POOL }));
  const { address, issuer, startAt } = await startPaying(world, notes, hash, { pool: POOL / 2n });
  await untilSafe(world, startAt + period);
  await stayQuiet(world);
  mustEqual("the epochs of a period with too little", await countEpochs(world, address), 0n);
  const next = await api.until(page(address), distributorResponse, "the pool is too small", ({ nextEpoch }) => nextEpoch?.belowMinimum === true && nextEpoch);
  mustEqual("the pool so far", { pool: next.pool, minPool: next.minPool }, { pool: String(POOL / 2n), minPool: String(POOL) });

  await payIn(notes, issuer, address, POOL);
  const epoch = await untilProposed(world, address);
  mustEqual("the start of the period", epoch.periodStart, startAt);
  const covered = (epoch.periodEnd - startAt) / period;
  must(covered >= 2n, "the epoch covers only one period");
  const shown = await api.until(`${page(address)}/epochs/1`, epochResponse, "epoch 1 exists", (answer) => answer);
  mustEqual("the epoch", { pool: shown.pool, periodsCovered: shown.periodsCovered }, { pool: String(POOL + POOL / 2n), periodsCovered: Number(covered) });
  notes.evidence({ minPool: POOL, pool: shown.pool, periodsCovered: covered });
}

/** C10 */
async function endUnclaimed(world: ChainWorld, notes: Notes): Promise<void> {
  const { api, client, limits, signal, stranger, watch } = world;
  const { hash } = await world.fiveShares();
  const { address } = await startPaying(world, notes, hash, { claimWindow: limits.minClaimWindow });
  const { total } = await untilOpen(world, address);
  const late = await prepareClaim(world, address, 1n, recipientOf(world, 3).address);
  const claimed = await claimFor(world, notes, address, 1n, recipientOf(world, 4).address);
  // Nobody else claims, and the publisher closes the epoch on its own.
  await watch.until(address, "epoch 1 is closed", ({ last }) => last !== null && (last.id > 1n || last.status === "Closed"));
  await mustRefuse(world, stranger.address, late.call, "WrongStatus");
  const second = await untilProposed(world, address, 2n);
  const [closed, next] = await Promise.all([1, 2].map((id) =>
    api.until(`${page(address)}/epochs/${id}`, epochResponse, `epoch ${id} is as on the chain`, (answer) => (id === 2 || answer.status === "closed") && answer),
  ));
  const closeTx = present(closed?.tx.close, "epoch 1 was closed without a transaction");
  const closing = await patiently(signal, () => client.getTransactionReceipt({ hash: closeTx }));
  notes.transaction(closing.transactionHash);
  const [event] = parseEventLogs({ abi: distributorAbi, eventName: "EpochClosed", logs: closing.logs });
  mustEqual("what came back", event?.args.returned, total - claimed);
  mustEqual("the next pool", next?.pool, String(POOL - claimed));
  notes.evidence({ claimed, returned: total - claimed, nextPool: next?.pool, nextPeriodStart: second.periodStart });
}

/** C11 */
async function changeRules(world: ChainWorld, notes: Notes): Promise<void> {
  const { api } = world;
  const old = await world.fiveShares();
  const only = recipientOf(world, 3).address;
  const rules = fixedRules(world, [{ account: only, share: 1n }]);
  const hash = await publishRules(world, rules);
  const { address, issuer } = await startPaying(world, notes, old.hash);
  const receipt = await issuer.send({ to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "schedulePolicy", args: [hash] }) });
  notes.transaction(receipt.transactionHash);
  const [event] = parseEventLogs({ abi: distributorAbi, eventName: "PolicyScheduled", logs: receipt.logs });
  const { effectiveAt } = present(event, "nothing was scheduled").args;
  const pending = await api.until(page(address), distributorResponse, "new rules are waiting", (answer) => answer.pendingPolicy);
  mustEqual("the rules that wait", pending, { policyHash: hash, effectiveAt: Number(effectiveAt), policy: rules, recipients: { kind: "fixed", count: 1 } });

  // Every period gets money for an epoch of its own, so there is one exact place for the change.
  const seen: { epoch: bigint; periodStart: bigint; isNew: boolean }[] = [];
  let isNew = false;
  for (let id = 1n; !isNew; id++) {
    const epoch = await untilProposed(world, address, id);
    isNew = epoch.periodStart >= effectiveAt;
    mustEqual(`the rules of epoch ${id}, which starts ${isNew ? "after" : "before"} the change`, epoch.policyHash, isNew ? hash : old.hash);
    seen.push({ epoch: id, periodStart: epoch.periodStart, isNew });
    if (!isNew) await payIn(notes, issuer, address, POOL);
  }
  must(seen.length > 1, "no epoch had the old rules, so this shows nothing");
  const last = BigInt(seen.length);
  const now = await api.until(page(address), distributorResponse, "the new rules apply", ({ policyHash, pendingPolicy }) => policyHash === hash && { pendingPolicy });
  mustEqual("the rules that wait after the change", now.pendingPolicy, null);
  mustEqual("who gets paid now", (await readPayouts(world, address, last)).map(({ account }) => account), [only]);
  notes.evidence({ effectiveAt, epochs: seen });
}

/** C12 */
async function changeOperators(world: ChainWorld, notes: Notes): Promise<void> {
  const { api, client, link, period, stranger, wallets, watch } = world;
  const [publisher, attester] = [present(wallets[12], "there is no publisher").address, present(wallets[13], "there is no attester").address];
  const { hash } = await world.fiveShares();
  const { address, issuer } = await startPaying(world, notes, hash);
  await untilProposed(world, address); // until here, Azara serves it
  const receipt = await issuer.send({ to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "scheduleRoles", args: [publisher, attester] }) });
  notes.transaction(receipt.transactionHash);
  const [event] = parseEventLogs({ abi: distributorAbi, eventName: "RolesScheduled", logs: receipt.logs });
  const { effectiveAt } = present(event, "nothing was scheduled").args;
  const pending = await api.until(page(address), distributorResponse, "new operators are waiting", (answer) => answer.pendingOperators);
  mustEqual("the operators that wait", pending, { publisher, attester, effectiveAt: Number(effectiveAt) });

  const applying = { to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "applyRoles" }) };
  await mustRefuse(world, stranger.address, applying, "TooEarly");
  await watch.untilTime(effectiveAt);
  const applied = await stranger.send(applying);
  notes.transaction(applied.transactionHash);
  const operators = await api.until(page(address), distributorResponse, "the new operators work", (answer) => answer.pendingOperators === null && answer.operators);
  mustEqual("the operators", operators, { publisher, attester, azara: false, retired: false });

  // There is money, and a whole period ends. Azara must leave both alone.
  await payIn(notes, issuer, address, POOL);
  const before = await countEpochs(world, address);
  const nextStart = await readNow(link, (blockNumber) => client.readContract({ abi: distributorAbi, address, functionName: "nextPeriodStart", blockNumber }));
  const { timestamp } = await client.getBlock();
  await untilSafe(world, nextStart + ((timestamp - nextStart) / period + 1n) * period);
  await stayQuiet(world);
  mustEqual("the number of epochs", await countEpochs(world, address), before);
  notes.evidence({ effectiveAt, epochs: before, publisher, attester });
}

/** C14 */
async function shareRevenue(world: ChainWorld, notes: Notes): Promise<void> {
  const { api, client, link, signal, stranger } = world;
  const { address, splitter: made, receipt } = await world.splitting();
  const splitter = present(made, "there is no splitter");
  notes.transaction(receipt.transactionHash);
  const issuer = world.nextIssuer();
  const read = (functionName: "pending" | "owed" | "totalReceived" | "totalShared") =>
    readNow(link, (blockNumber) => client.readContract({ abi: splitterAbi, address: splitter, functionName, blockNumber }));
  const balanceOf = (account: Address) => readNow(link, (blockNumber) => client.getBalance({ address: account, blockNumber }));
  const release = { to: splitter, data: encodeFunctionData({ abi: splitterAbi, functionName: "release" }) };

  // Three tenths of 10,001 are 3,000.3, and the distributor gets the larger half of the last unit.
  const paid = [10_001n, POOL];
  for (const value of paid) {
    await payIn(notes, issuer, splitter, value);
    // The publisher releases what is worth the gas, and may be faster than this.
    while ((await read("pending")) > 0n) {
      await stranger.send(release).then(({ transactionHash }) => {
        notes.transaction(transactionHash);
      }, (error: unknown) => {
        if (!/NothingToRelease|reverted/.test(String(error))) throw error;
      });
    }
  }
  const releases = await patiently(signal, () => client.getContractEvents({ abi: splitterAbi, address: splitter, eventName: "Released", fromBlock: receipt.blockNumber, strict: true }));
  mustEqual("the shares", releases.map(({ args }) => args), paid.map((received) => ({ received, shared: (received * BigInt(SHARE_BPS) + 9_999n) / 10_000n })));
  const [received, shared, owed] = [await read("totalReceived"), await read("totalShared"), await read("owed")];
  mustEqual("the totals", { received, owed }, { received: 10_001n + POOL, owed: received - shared });
  mustEqual("what the distributor holds", await balanceOf(address), shared);

  const beneficiary = lowercase(await patiently(signal, () => client.readContract({ abi: splitterAbi, address: splitter, functionName: "beneficiary" })));
  const withdrawal = await stranger.send({ to: splitter, data: encodeFunctionData({ abi: splitterAbi, functionName: "withdraw" }) });
  notes.transaction(withdrawal.transactionHash);
  mustEqual("what the beneficiary got", await gained(world, beneficiary, withdrawal), owed);
  mustEqual("what is left in the splitter", await balanceOf(splitter), 0n);

  const { splitters, asset } = await api.until(page(address), distributorResponse, "the splitter has shared everything", (answer) =>
    answer.splitters[0]?.totalReceived === String(received) && answer,
  );
  mustEqual("the splitter in the API", { splitters, asset: asset.address }, {
    splitters: [{
      address: splitter, beneficiary, shareBps: SHARE_BPS, totalReceived: String(received), totalShared: String(shared), createdTx: receipt.transactionHash,
    }],
    asset: ZERO_ADDRESS,
  });
  const { items } = await api.get(`${page(address)}/fundings`, fundingsResponse);
  mustEqual("the payments in the API", items.map((item) => ({ amount: item.amount, splitter: item.splitter })), releases.map(({ args }) => ({
    amount: String(args.shared), splitter: { address: splitter, shareBps: SHARE_BPS },
  })).reverse());
  notes.evidence({ splitter, received, shared, owed });
}

export const CHANGES: readonly ChainScenario[] = [
  { id: "C8", title: "Stop an epoch in its review and propose the period again", environments: TEST_NETWORKS, run: stopAndProposeAgain },
  { id: "C9", title: "Wait with a pool below the minimum and pay two periods at once", environments: TEST_NETWORKS, run: waitForEnoughMoney },
  { id: "C10", title: "Close an epoch after its claim window and pay the rest out in the next one", environments: TEST_NETWORKS, run: endUnclaimed },
  { id: "C11", title: "Announce new rules and apply them to exactly the right period", environments: TEST_NETWORKS, run: changeRules },
  { id: "C12", title: "Hand a distributor over to other operators", environments: TEST_NETWORKS, run: changeOperators },
  { id: "C14", title: "Pass on 30% of the revenue and leave the rest to the beneficiary", environments: TEST_NETWORKS, run: shareRevenue },
];

