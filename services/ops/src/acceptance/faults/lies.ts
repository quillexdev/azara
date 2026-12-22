// What happens when something that Azara relies on isn't true: a root, a stored ledger, or what a
// token says about its own balances. Nobody may be paid because of it.
import { gunzipSync, gzipSync } from "node:zlib";
import { firstBlockAtOrAfter, safeBlock } from "@azara/chain/blocks";
import { maxPoolOf } from "@azara/chain/config";
import { ledgers, tokens } from "@azara/db/schema";
import { computeEpoch, hashLedger, nextPeriod, writeLedger, writeResult, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { distributorResponse, epochResponse } from "@azara/protocol/api";
import { eq } from "drizzle-orm";
import { encodeFunctionData, parseAbi, parseEventLogs } from "viem";
import { recomputeOnSite } from "../../autopilot/browser.ts";
import { NeedsAgent } from "../../autopilot/steps.ts";
import { creationCode } from "../../contracts/build.ts";
import { must, mustEqual, present } from "../check.ts";
import {
  countEpochs, createDistributor, holderRules, mintAbi, mustRefuse, payIn, POOL, publishRules, startPaying, stayQuiet, untilOpen, untilProposed, untilSafe,
} from "../distributors.ts";
import type { Notes } from "../runner.ts";
import { patiently, readNow } from "../wallets.ts";
import { holdWorkers } from "./control.ts";
import { readReview, untilAlarm, untilFound } from "./shared.ts";
import type { FaultScenario, FaultWorld, Review } from "./shared.ts";

const TOKEN = 10n ** 18n;
/** A period that begins this late leaves time to change the token in the middle of it. */
const LATER = 40n;

const shaveAbi = parseAbi(["function shave(address account, uint256 amount)"]);
const page = (address: Address) => `/v1/distributors/${address}`;
const failedIn = ({ checks }: Review): string[] => checks.filter(({ passed }) => !passed).map(({ id }) => id);

/** What a distributor holds for its next epoch, and what it owes. */
function readMoney({ client, link }: FaultWorld, address: Address): Promise<{ available: bigint; reserved: bigint }> {
  const read = { abi: distributorAbi, address } as const;
  return readNow(link, async (blockNumber) => {
    const [available, reserved] = await Promise.all([
      client.readContract({ ...read, functionName: "available", blockNumber }), client.readContract({ ...read, functionName: "reserved", blockNumber }),
    ]);
    return { available, reserved };
  });
}

/**
 * F1. The forger is the publisher of this distributor, and the service is still its attester. The
 * ledger is right in every detail, only the root pays everything to the forger. See D-44.
 */
async function proposeWrongRoot(world: FaultWorld, notes: Notes): Promise<void> {
  const { api, client, config, database: { db }, limits, operators, period, signal, stranger, wallets, watch } = world;
  const forger = present(wallets[12], "there is no forger");
  const { policy, hash } = await world.fiveShares();
  const issuer = world.nextIssuer();
  const { timestamp } = await client.getBlock();
  const { address, terms: { startAt } } = await createDistributor(world, notes, { issuer, policyHash: hash, startAt: timestamp + limits.roleDelay - period });
  const receipt = await issuer.send({
    to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "scheduleRoles", args: [forger.address, operators.attester] }),
  });
  const [event] = parseEventLogs({ abi: distributorAbi, eventName: "RolesScheduled", logs: receipt.logs });
  await watch.untilTime(present(event, "nothing was scheduled").args.effectiveAt);
  await stranger.send({ to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "applyRoles" }) });
  await payIn(notes, issuer, address, POOL);
  await untilSafe(world, startAt + period);

  const { ledger, forged, proposal } = await patiently(signal, async () => {
    const safe = await safeBlock(client, config.safeMode);
    const { start: periodStart, end: periodEnd } = present(nextPeriod({ nextStart: startAt, safeTime: safe.timestamp, period }), "no period is over");
    const window = { startBlock: await firstBlockAtOrAfter(client, periodStart), endBlock: await firstBlockAtOrAfter(client, periodEnd) };
    const rules = {
      mode: "fixed-split", chainId: BigInt(config.chainId), distributor: address, epochId: 1n, policyHash: hash, periodStart, periodEnd, ...window, pool: POOL,
      minAmount: BigInt(policy.minAmount),
    } as const;
    return {
      ledger: writeLedger({ ...rules, shares: policy.shares.map(({ account, share }) => ({ account, share: BigInt(share) })) }),
      forged: computeEpoch(writeLedger({ ...rules, shares: [{ account: forger.address, share: 1n }] })),
      proposal: { epochId: 1n, pool: POOL, periodStart, periodEnd, ...window },
    };
  });
  const honest = computeEpoch(ledger);
  const { dataHash } = honest;
  // Whoever has the key of a publisher may also have got this far.
  await db.insert(ledgers).values({
    dataHash, bodyGzip: gzipSync(ledger), rawBytes: ledger.length, resultGzip: gzipSync(writeResult(honest)), tree: honest.tree.nodes,
  });
  const { root, total } = forged;
  const proposed = await forger.send({
    to: address,
    data: encodeFunctionData({
      abi: distributorAbi, functionName: "propose", args: [{ ...proposal, root, dataHash, total, recipients: 1, dataURI: `${api.url}/v1/ledgers/${dataHash}` }],
    }),
  });
  notes.transaction(proposed.transactionHash);

  const first = await untilFound(world, "a first verdict of the attester", () => readReview(world, address, 1n), 60);
  mustEqual("the first verdict", { attempt: first.attempt, verdict: first.verdict, failed: failedIn(first) }, { attempt: 1, verdict: "rechecking", failed: ["A9"] });
  await watch.until(address, "the attester cancels epoch 1", ({ last }) => last?.status === "Cancelled");
  const second = present(await readReview(world, address, 1n), "the attester has noted nothing");
  mustEqual("the second verdict", { attempt: second.attempt, verdict: second.verdict, failed: failedIn(second) }, { attempt: 2, verdict: "cancelled", failed: ["A9"] });
  const alarm = await untilAlarm(world, "attester", "ATTESTER_REJECTED", address);
  const { cancelledBy } = await api.until(`${page(address)}/epochs/1`, epochResponse, "epoch 1 is cancelled", (answer) => answer.status === "cancelled" && answer);
  mustEqual("who stopped it", cancelledBy, "attester");

  mustEqual("the money", await readMoney(world, address), { available: POOL, reserved: 0n });
  const claim = encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [1n, forger.address, total, []] });
  await mustRefuse(world, forger.address, { to: address, data: claim }, "WrongStatus");
  notes.evidence({
    alarm, forgedRoot: root, honestRoot: honest.root, secondsBetweenChecks: Math.round((second.checkedAt.getTime() - first.checkedAt.getTime()) / 1_000),
    check: second.checks.find(({ id }) => id === "A9")?.detail,
  });
}

/** The same ledger, except that the last account has one share more or less. */
export function changeOneByte(ledger: Uint8Array): Uint8Array {
  const damaged = Uint8Array.from(ledger);
  const at = new TextDecoder().decode(ledger).lastIndexOf("\nend,") - 1;
  const digit = present(damaged[at], "the ledger has no last line");
  damaged[at] = digit === 0x39 ? 0x38 : digit + 1; // a 9 becomes an 8, any other digit one more
  return damaged;
}

/** F2 */
async function damageLedger(world: FaultWorld, notes: Notes): Promise<void> {
  const { api, database: { db }, env, signal, watch } = world;
  const { hash } = await world.fiveShares();
  const store = (dataHash: Hex, bodyGzip: Uint8Array) => db.update(ledgers).set({ bodyGzip }).where(eq(ledgers.dataHash, dataHash));
  let putBack = () => Promise.resolve();
  // Without an attester there is time to change the ledger before anybody has looked at it.
  const release = await holdWorkers(env, "attester", signal);
  try {
    const { address } = await startPaying(world, notes, hash);
    const { dataHash } = await untilProposed(world, address);
    const [row] = await db.select({ body: ledgers.bodyGzip }).from(ledgers).where(eq(ledgers.dataHash, dataHash));
    const { body } = present(row, "the ledger is not stored");
    putBack = async () => { await store(dataHash, body); };
    const whole = new Uint8Array(gunzipSync(body));
    mustEqual("the hash of the whole ledger", hashLedger(whole), dataHash);
    await store(dataHash, gzipSync(changeOneByte(whole)));

    // This is all that a visitor needs to notice it, and the website does just that.
    const served = hashLedger(new Uint8Array(await (await api.request(`/v1/ledgers/${dataHash}`)).arrayBuffer()));
    must(served !== dataHash, "the API still serves the whole ledger");
    await api.until(`${page(address)}/epochs/1`, epochResponse, "epoch 1 is in the API", (answer) => answer.dataHash === dataHash);
    const site = await recomputeInBrowser(world, address, 1n);
    if (site !== null) mustEqual("what the website says", site, "No match");

    await release();
    await watch.until(address, "the attester cancels epoch 1", ({ last }) => last !== null && (last.id > 1n || last.status === "Cancelled"));
    const review = present(await readReview(world, address, 1n), "the attester has noted nothing");
    mustEqual("the verdict", { attempt: review.attempt, verdict: review.verdict, failed: failedIn(review) }, { attempt: 1, verdict: "cancelled", failed: ["A2"] });
    const alarm = await untilAlarm(world, "attester", "ATTESTER_REJECTED", address);
    const second = await untilOpen(world, address, 2n);
    notes.evidence({ alarm, dataHash, served, website: site ?? "none runs here", secondEpoch: second.dataHash });
  } finally {
    await release();
    await putBack();
  }
}

/** What the website says about an epoch. Null on the workbench, when no website runs there. */
async function recomputeInBrowser({ env, log, signal }: FaultWorld, distributor: Address, epoch: bigint): Promise<"Match" | "No match" | null> {
  const { WEB_URL: url, SITE_PREVIEW_SECRET: secret } = env;
  const isWorkbench = new URL(url).hostname === "127.0.0.1";
  if (isWorkbench && !(await fetch(url).then(() => true, () => false))) return null;
  return await recomputeOnSite({ url, secret, log, signal }, distributor, epoch).then(() => "Match" as const, (error: unknown) => {
    if (error instanceof NeedsAgent) return "No match" as const;
    throw error;
  });
}

/** F8 */
async function distrustToken(world: FaultWorld, notes: Notes): Promise<void> {
  const { api, builds, chain, client, config, database: { db }, minter, period, recipients, watch } = world;
  const pool = maxPoolOf(config, ZERO_ADDRESS) / 1_000n + 7n; // with less, nobody is told that it waits
  const issuer = world.nextIssuer();
  await chain.client.setBalance({ address: issuer.address, value: (await client.getBalance({ address: issuer.address })) + pool });
  const token = await minter.deploy(creationCode(builds.contracts.SilentToken, [minter.address]));
  const holders = recipients.slice(0, 3).map(({ address }) => address);
  for (const holder of holders) {
    await minter.send({ to: token, data: encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [holder, 1_000n * TOKEN] }) });
  }
  const hash = await publishRules(world, holderRules(world, token, []));
  const { timestamp } = await client.getBlock();
  const { address, startAt } = await startPaying(world, notes, hash, { startAt: timestamp + LATER, pool, issuer });
  await watch.untilTime(startAt + period / 2n);
  const victim = present(holders[0], "nobody holds the token");
  const { transactionHash, logs } = await minter.send({ to: token, data: encodeFunctionData({ abi: shaveAbi, functionName: "shave", args: [victim, TOKEN] }) });
  notes.transaction(transactionHash);
  mustEqual("the number of events about the lost tokens", logs.length, 0);

  const hold = await api.until(page(address), distributorResponse, "the next epoch waits", (answer) => answer.hold);
  mustEqual("why it waits", { code: hold.code, periodStart: hold.periodStart }, { code: "RECONCILIATION_FAILED", periodStart: Number(startAt) });
  const alarm = await untilAlarm(world, "publisher", "EPOCH_HELD", address);
  await stayQuiet(world);
  mustEqual("the number of epochs", await countEpochs(world, address), 0n);
  mustEqual("the money", await readMoney(world, address), { available: pool, reserved: 0n });
  const [row] = await db.select({ status: tokens.status }).from(tokens).where(eq(tokens.address, token));
  mustEqual("what is noted about the token", row?.status, "unreliable");
  notes.evidence({ alarm, token, account: victim });
}

const ONLY_HERE = ["rehearsal"] as const;

export const LIES: readonly FaultScenario[] = [
  { id: "F1", title: "Propose a wrong root and have it cancelled after two checks", environments: ONLY_HERE, run: proposeWrongRoot },
  { id: "F2", title: "Change one byte of a stored ledger and have it noticed", environments: ONLY_HERE, isAlone: true, run: damageLedger },
  { id: "F8", title: "Pay nobody when a token changes a balance without an event", environments: ONLY_HERE, run: distrustToken },
];
