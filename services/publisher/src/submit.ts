// One round of the publisher: looks at every distributor it serves, and proposes the epochs
// that are due. Whatever a round leaves behind, the next one goes on from there.
import { blockTime, safeBlock } from "@azara/chain/blocks";
import type { BlockFinder, BlockTime } from "@azara/chain/blocks";
import { isFullPool, ledgerUrl, maxPoolOf, weighAmount } from "@azara/chain/config";
import type { ChainConfig } from "@azara/chain/config";
import { isLastBeforeNewRules, policyHashFor, readDistributor } from "@azara/chain/distributor";
import type { DistributorState } from "@azara/chain/distributor";
import { findSpan, findWindow, fitsLedger, partOf } from "@azara/chain/snapshot";
import type { Rounds } from "@azara/chain/turns";
import type { Outbox, OutboxTx, TxIntent } from "@azara/chain/tx";
import { chunk, createOutboxStore, createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { distributors, factories, splitters, tokens } from "@azara/db/schema";
import { AzaraError } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import type { HoldCode } from "@azara/protocol/errors";
import { reasonOf } from "@azara/shared";
import type { Logger, Service } from "@azara/shared";
import { and, asc, eq, or } from "drizzle-orm";
import { decodeFunctionData, encodeFunctionData } from "viem";
import type { PublicClient } from "viem";
import { buildEpoch } from "./build.ts";
import type { BuiltEpoch } from "./build.ts";
import {
  JobChanged, packLedger, readCancellation, readJob, readPolicy, removeLedger, saveJob, servedBy, settleJobs, sizeOf, storeLedger,
} from "./jobs.ts";
import type { JobKey, JobRow } from "./jobs.ts";
import { plan, poolOf } from "./plan.ts";
import type { EpochOrder, Plan } from "./plan.ts";
import type { Space } from "./space.ts";

const MINUTE = 60_000;
/** The longest pause before an epoch is computed again that is held. */
const LONGEST_PAUSE = 360 * MINUTE;
/** The same after any other failure. An RPC that was away causes those too, and then nobody should have to wait long. */
const PAUSE_AFTER_FAILURE = 30 * MINUTE;
/** After so many in a row, somebody should look. That takes about an hour for failed computations, and half as long for failed proposals. */
const FAILURES_BEFORE_ALARM = 8;
/** Reads that are made at the same moment share one request, and this many still fit into it. */
const READ_TOGETHER = 40;
/** A proposal that waited longer than this may pay out too little by now. The attester excuses twice as long. */
const FRESH_FOR_MS = 5 * MINUTE;
/** A period that ended longer ago than this can't be left out any more. The attester excuses six hours, and ten minutes are for the way into a block. */
const EXCUSED_SECONDS = 6n * 3_600n - 600n;
/** After so long without an answer from the attester, or half of the time that it has, somebody should look. */
const SILENCE_SECONDS = 7_200n;
/** Anybody can create a distributor that will never pay. Nobody has to look at one with less, in millionths of the limit per epoch. */
const WORTH_A_LOOK = 1_000n;

export type Publisher = {
  db: Db;
  client: PublicClient;
  config: ChainConfig;
  outbox: Outbox;
  publicApiUrl: string;
  log: Logger;
  alert: Service<unknown>["alert"];
  space: Space;
  finder: BlockFinder;
};

export const cancelPurpose = (distributor: Address, epochId: bigint) => `cancel:${distributor}:${epochId}`;
export const proposePurpose = (distributor: Address, epochId: number, dataHash: Hex) =>
  `propose:${distributor}:${epochId}:${dataHash}`;

/** The pause after the given number of failures in a row. */
function later(attempt: number, first: number, longest: number): Date {
  return new Date(Date.now() + Math.min(longest, first * 2 ** Math.min(attempt, 20)));
}

export async function cancelEpoch({ outbox }: Pick<Publisher, "outbox">, distributor: Address, epochId: bigint): Promise<void> {
  const data = encodeFunctionData({ abi: distributorAbi, functionName: "cancel", args: [epochId] });
  await outbox.enqueue({ purpose: cancelPurpose(distributor, epochId), to: distributor, data });
}

type Signer = Pick<Publisher, "db" | "client" | "config" | "finder">;
type Request = Pick<OutboxTx, "to" | "data" | "value" | "createdAt">;

/**
 * Has the last word before a transaction is signed. Tells why not, or null. The API writes into
 * the same database, so what stands there is no reason to use this key for anything but the four
 * calls that it exists for, at contracts that one of Azara's factories knows.
 */
export async function refuse(context: Signer, { to, data, value, createdAt }: Request): Promise<string | null> {
  const { db, client, config } = context;
  const call = readCall(data);
  if (to === null || value !== 0n || call === null) return "the publisher never sends that";
  // Not always the newest factory, because the distributors of an older one are still served. But only the
  // configuration says which ones are Azara's, because anybody can write a contract that answers like a factory.
  const factories = [config.factory, ...config.olderFactories];
  const [origin] = await db
    .select({ factory: distributors.factory })
    .from(distributors)
    .leftJoin(splitters, eq(splitters.distributor, distributors.address))
    .where(or(eq(distributors.address, to), eq(splitters.address, to)))
    .limit(1);
  const isKnown = origin !== undefined && factories.includes(origin.factory) && (await client.readContract({
    abi: factoryAbi, address: origin.factory, functionName: call.functionName === "release" ? "isSplitter" : "isDistributor", args: [to],
  }));
  if (!isKnown) return `no factory knows ${to}`;
  if (call.functionName !== "propose") return null;
  const isFresh = Date.now() - createdAt.getTime() < FRESH_FOR_MS;
  return await findObjection(context, to, call, isFresh).catch((error: unknown) => {
    // Some of its transfers are not stored any more. Nothing else in the outbox may wait for them.
    if (error instanceof AzaraError) return error.message;
    throw error;
  });
}

type Period = { start: bigint; end: bigint };
type Proposal = { pool: bigint; periodStart: bigint; periodEnd: bigint };
type Call = { functionName: "cancel" | "close" | "release" } | ({ functionName: "propose" } & Proposal);

/**
 * Finds out what the attester would object to by now, because a proposal can wait for hours until it is
 * signed. Null when that is nothing. With an objection, it is computed again.
 */
async function findObjection(
  context: Signer, distributor: Address, { pool, periodStart, periodEnd }: Proposal, isFresh: boolean,
): Promise<string | null> {
  const { db, client, config } = context;
  const latest = await blockTime(client, "latest");
  const state = await readDistributor(client, distributor, latest.number);
  const policy = await readPolicy(db, policyHashFor(state, periodStart));
  if (policy === null) return "the file of its rules is gone";
  const step = BigInt(policy.periodSeconds);
  const covered = (periodEnd - periodStart) / step;
  const over = (latest.timestamp - periodStart) / step;
  const due = (latest.timestamp - EXCUSED_SECONDS - periodStart) / step;
  const limit = maxPoolOf(config, state.asset);
  if (pool > limit) return `it pays out ${pool}, and the limit per epoch is ${limit} by now`;
  const funds = poolOf(state.available, limit);
  const isBelowMinimum = pool < BigInt(policy.minPool) && !isLastBeforeNewRules(state, { start: periodStart, end: periodEnd });
  if (covered >= due && !isBelowMinimum && (isFresh || isFullPool(pool, funds, limit))) return null;

  // When no other period fits into its ledger, it is right to leave some out, and to pay only the part of the others.
  const isCut = covered < over && !(await hasRoom(context, policy, { start: periodStart, end: periodEnd + step }));
  if (isBelowMinimum && !isCut) return "it pays out less than the minimum of its rules";
  if (covered < due) {
    if (!isCut) return "it leaves out a period that ended hours ago";
    const most = partOf(funds, { covered, over: due });
    if (pool > most) return `it pays out ${pool}, and by now the part of its periods is at most ${most}`;
  }
  const least = isCut ? partOf(funds, { covered, over }) : funds;
  return isFresh || isFullPool(pool, least, limit) ? null : "there is more to pay out by now";
}

/** Whether an epoch could cover this much. That is also so while the end of it can still change, because then nobody could try. */
async function hasRoom({ db, client, config, finder }: Signer, policy: Policy, { start, end }: Period): Promise<boolean> {
  if (policy.mode === "fixed-split") return true;
  const safe = await safeBlock(client, config.safeMode);
  if (safe.timestamp < end) return true;
  const window = await findWindow(finder, { start, end }, safe);
  return await fitsLedger({ store: createTransferStore(db), maxTransfers: config.maxTransfers }, policy.token, window);
}

/** What the publisher's transactions can ask for. Null for anything else. */
function readCall(data: Hex): Call | null {
  try {
    const { functionName, args } = decodeFunctionData({ abi: [...distributorAbi, ...splitterAbi], data });
    if (functionName === "propose") {
      const [{ pool, periodStart, periodEnd }] = args;
      return { functionName, pool, periodStart, periodEnd };
    }
    return functionName === "cancel" || functionName === "close" || functionName === "release" ? { functionName } : null;
  } catch {
    return null;
  }
}

/** Returns how many distributors were looked at. */
export async function publishRound(context: Publisher, rounds: Rounds, signal: AbortSignal): Promise<number> {
  const { db, client, config, outbox, log } = context;
  const latest = await blockTime(client, "latest");
  const safe = await safeBlock(client, config.safeMode);
  await settleJobs(db, latest.timestamp);
  const served = await db
    .select({ address: distributors.address })
    .from(distributors)
    .where(servedBy(outbox.sender, config.assets.map(({ address }) => address)))
    .orderBy(asc(distributors.address));
  const attesters = new Set((await db.select({ address: factories.attester }).from(factories)).map(({ address }) => address));
  const isOver = () => signal.aborted;
  const noteFailure = (error: unknown, distributor: Address | undefined) => {
    log.warn({ err: error, distributor }, "could not serve a distributor");
  };
  const due: DistributorState[] = [];
  const unread: string[] = [];
  let seen = 0;
  for (const part of chunk(served, READ_TOGETHER)) {
    // A new block for each part, because an RPC forgets the state of an old one while others are served.
    const block = await client.getBlockNumber();
    const states = await Promise.allSettled(part.map(({ address }) => readDistributor(client, address, block)));
    for (const [i, read] of states.entries()) {
      // What was proposed stays so, and the next round gets past it quickly.
      if (isOver()) return seen;
      seen += 1;
      try {
        if (read.status === "rejected") {
          unread.push(reasonOf(read.reason));
          throw read.reason;
        }
        if (attesters.has(read.value.attester)) noteSilence(context, read.value, latest.timestamp);
        const step = await findStep(context, read.value, safe);
        if (step?.next.action === "build") due.push(read.value);
        else if (step !== null) await take(context, step, safe, signal);
      } catch (error) {
        if (isOver()) return seen;
        noteFailure(error, part[i]?.address);
      }
    }
  }
  // When none of them could be read, the RPC is at fault. Without an error, it would look as if there was nothing to do.
  if (served.length > 0 && unread.length === served.length) throw new Error(`no distributor could be read: ${unread[0]}`);
  // Computing an epoch can take long, and anybody can create distributors whose epochs always fail. So it
  // comes last, and a round that runs out of time has at least begun with those that hold the most.
  for (const { address } of rounds.over(due, ({ asset, available }) => weighAmount(config, asset, available), signal)) {
    try {
      // Others were served for a while, so look at this one again.
      const step = await findStep(context, await readDistributor(client, address, await client.getBlockNumber()), safe);
      if (step !== null) await take(context, step, safe, signal);
    } catch (error) {
      if (isOver()) return seen;
      noteFailure(error, address);
    }
  }
  return seen;
}

/**
 * Raises an alarm about a proposal that our attester doesn't answer. It can't do that itself when it is down. An
 * issuer can name another one, and nobody here can do anything about that.
 */
function noteSilence({ config, alert }: Publisher, { address, asset, available, last, staleAfter }: DistributorState, now: bigint): void {
  if (last?.status !== "Proposed" || weighAmount(config, asset, available + last.total) < WORTH_A_LOOK) return;
  const patience = staleAfter / 2n < SILENCE_SECONDS ? staleAfter / 2n : SILENCE_SECONDS;
  if (now - last.proposedAt <= patience) return;
  const message = `the attester has not answered epoch ${last.id} of ${address}, which expires ${staleAfter} seconds after its proposal`;
  alert("NO_VERDICT", message, { distributor: address, epochId: last.id.toString() });
}

type Step = { state: DistributorState; key: JobKey; job: JobRow | null; epochId: number | null; next: Exclude<Plan, { action: "wait" }> };

/** Finds out what to do next for one distributor. Null when that is nothing for now. */
async function findStep(context: Publisher, state: DistributorState, safe: BlockTime): Promise<Step | null> {
  const { db, config, outbox } = context;
  if (state.publisher !== outbox.sender) return null; // the operators changed a moment ago
  const key: JobKey = { distributor: state.address, periodStart: state.nextPeriodStart };
  const epochId = state.last === null ? null : Number(state.last.id);
  const job = await readJob(db, key);
  if (job?.state === "built" && (job.epochId ?? 0) > (epochId ?? 0)) {
    await followProposal(context, state, key, job);
    return null;
  }
  const next = plan({
    state,
    job,
    cancellation: await readCancellation(db, state),
    policy: await readPolicy(db, policyHashFor(state, state.nextPeriodStart)),
    chainId: config.chainId,
    safeTime: safe.timestamp,
    maxPool: maxPoolOf(config, state.asset),
  });
  const isPausing = next.action === "build" && job !== null && job.nextRunAt.getTime() > Date.now();
  return next.action === "wait" || isPausing ? null : { state, key, job, epochId, next };
}

async function take(context: Publisher, { state, key, job, epochId, next }: Step, safe: BlockTime, signal: AbortSignal): Promise<void> {
  const { db, outbox, log } = context;
  switch (next.action) {
    case "cancel":
      log.info({ distributor: state.address, epochId: next.epochId.toString() }, "the attester did not answer in time, cancelling the epoch");
      await cancelEpoch(context, state.address, next.epochId);
      await outbox.pump(signal);
      return;
    case "hold":
      await saveJob(db, key, job, { state: "held", epochId, lastErrorCode: next.code, lastError: next.reason });
      if (next.code !== "CANCELLED_BY_ISSUER") reportHold(context, state, state.available, next);
      return;
    case "release":
      await saveJob(db, key, job, { state: "building", epochId });
      return;
    case "try again": {
      const { readAgain, pauses } = next;
      log.warn({ distributor: state.address, epochId, readAgain, pauses }, "somebody stopped an epoch, computing it again");
      context.finder.forget();
      if (readAgain) {
        const policy = await readPolicy(db, state.last?.policyHash ?? state.policyHash);
        if (policy?.mode === "holders-twab") await createTransferStore(db).forget(policy.token);
      }
      await saveJob(db, key, job, { state: "building", epochId, ...(pauses === 0 ? {} : { nextRunAt: later(pauses - 1, MINUTE, 60 * MINUTE) }) });
      return;
    }
    case "roll over":
      await saveJob(db, key, job, { state: "rolled_over", epochId, periodEnd: next.periodEnd });
      return;
    case "build": {
      const { order, over, onlyIfTooMany } = next;
      const begun = await beginJob(db, key, job, { epochId, periodEnd: order.periodEnd });
      await buildAndPropose(context, { key, job: begun, order, over, onlyIfTooMany, epochId, safe }, signal);
    }
  }
}

/** Says that an epoch is being computed. A held job keeps saying that it is held until an attempt has worked. */
async function beginJob(db: Db, key: JobKey, job: JobRow | null, { epochId, periodEnd }: Pick<JobRow, "epochId" | "periodEnd">): Promise<JobRow> {
  if (job?.state === "held" && (job.lastErrorCode === "CAPACITY_EXCEEDED" || job.lastErrorCode === "RECONCILIATION_FAILED")) return job;
  if (job?.state !== "building") return await saveJob(db, key, job, { state: "building", epochId, periodEnd });
  if (job.periodEnd === periodEnd) return job;
  const { attempt, lastErrorCode, lastError } = job;
  return await saveJob(db, key, job, { state: "building", epochId, periodEnd, attempt, lastErrorCode, lastError });
}

/** Raises an alarm about funds that can't be paid out, unless there are next to none. */
function reportHold(
  { config, alert }: Publisher, { address, asset }: Pick<DistributorState, "address" | "asset">, funds: bigint,
  { code, reason }: { code: HoldCode | "NO_RECIPIENTS" | null; reason: string },
): void {
  if (weighAmount(config, asset, funds) < WORTH_A_LOOK) return;
  // The reason can name amounts and blocks, which are others at every attempt.
  alert("EPOCH_HELD", `the next epoch of ${address} waits: ${reason}`, { distributor: address, code }, `${address} ${code ?? "failed"}`);
}

/** Raises an alarm when nothing has worked for long. Computations and proposals can both fail, and they are counted together. */
function reportFailures(
  context: Publisher, distributor: Pick<DistributorState, "address" | "asset">, funds: bigint, { attempt, reason }: { attempt: number; reason: string },
): void {
  if (attempt < FAILURES_BEFORE_ALARM) return;
  reportHold(context, distributor, funds, { code: null, reason: `it could not be proposed in ${attempt} attempts. The last reason: ${reason}` });
}

type Build = {
  key: JobKey; job: JobRow; order: EpochOrder; over: bigint; onlyIfTooMany: boolean; epochId: number | null; safe: BlockTime;
};

async function buildAndPropose(context: Publisher, build: Build, signal: AbortSignal): Promise<void> {
  const { db, client, config, outbox, finder, log } = context;
  const { chainId, maxTransfers, maxRecipients } = config;
  const { key, job, over, onlyIfTooMany, epochId, safe } = build;
  const { distributor, periodStart, periodEnd, policy } = build.order;
  const store = createTransferStore(db);
  let covered = over;
  try {
    if (policy.mode === "holders-twab") {
      const [token] = await db.select({ status: tokens.status }).from(tokens).where(eq(tokens.address, policy.token));
      if (token?.status === "over_capacity") throw new AzaraError("CAPACITY_EXCEEDED", `${policy.token} has too many holders to follow`);
    }
    const span = await findSpan({ store, finder, maxTransfers }, { policy, periodStart, over }, safe);
    ({ covered } = span);
    if (onlyIfTooMany && covered === over) {
      await saveJob(db, key, job, { state: "rolled_over", epochId, periodEnd });
      return;
    }
    const order = { ...build.order, periodEnd: span.periodEnd, pool: partOf(build.order.pool, span) };
    const built = await buildEpoch({ client, store, chainId, maxTransfers, maxRecipients }, order, span.window);
    if (policy.mode === "holders-twab") {
      // It adds up again, so an earlier failure was not the fault of the token.
      await db.update(tokens).set({ status: "ok" }).where(and(eq(tokens.address, policy.token), eq(tokens.status, "unreliable")));
    }
    await propose(context, build, order, built);
  } catch (error) {
    if (signal.aborted || error instanceof JobChanged) throw error;
    const isNobodyPaid = error instanceof AzaraError && error.code === "NO_RECIPIENTS";
    // More time would not help, because the epoch can't grow. Below the minimum, nobody expects a payout.
    const problem = isNobodyPaid && covered < over && !onlyIfTooMany
      ? new AzaraError("CAPACITY_EXCEEDED", `only ${covered} of ${over} periods fit into one epoch, and in those ${reasonOf(error)}`)
      : error;
    await noteProblem(context, build, problem);
    return;
  }
  log.info({ distributor, epochId: build.order.epochId.toString(), covered: covered.toString(), over: over.toString() }, "computed an epoch");
  await outbox.pump(signal);
}

/** The transaction that proposes an epoch. */
export function proposalOf({ publicApiUrl }: Pick<Publisher, "publicApiUrl">, order: EpochOrder, { input, result }: BuiltEpoch): TxIntent {
  const { distributor, epochId, pool, periodStart, periodEnd } = order;
  const { root, dataHash, total } = result;
  const data = encodeFunctionData({
    abi: distributorAbi,
    functionName: "propose",
    args: [{
      epochId, root, dataHash, total, pool, periodStart, periodEnd, startBlock: input.startBlock, endBlock: input.endBlock,
      recipients: result.payouts.length, dataURI: ledgerUrl(publicApiUrl, dataHash),
    }],
  });
  return { purpose: proposePurpose(distributor, Number(epochId), dataHash), to: distributor, data };
}

/** Stores the epoch and the intent to propose it in one step, so that a crash leaves both or none. */
async function propose(context: Publisher, { key, job }: Build, order: EpochOrder, built: BuiltEpoch): Promise<void> {
  const { db, config, outbox, space } = context;
  const { distributor, pool, periodEnd } = order;
  const { result } = built;
  const { dataHash } = result;
  const epochId = Number(order.epochId);
  const packed = await packLedger(built);
  await space.require(sizeOf(packed, result.payouts.length), weighAmount(config, order.policy.asset, pool));
  await db.transaction(async (tx) => {
    await storeLedger(tx, { distributor, epochId }, packed, built);
    await saveJob(tx, key, job, { state: "built", epochId, periodEnd, dataHash, attempt: job.attempt });
    await createOutboxStore(tx).enqueue(outbox.sender, proposalOf(context, order, built));
  });
}

/** Decides what a failed attempt means for the job. */
async function noteProblem(context: Publisher, { key, job, order, epochId }: Build, error: unknown): Promise<void> {
  const { db, config, log } = context;
  const { distributor, periodEnd, policy } = order;
  const attempt = job.attempt + 1;
  const code = error instanceof AzaraError ? error.code : null;
  const reason = reasonOf(error);
  if (code === "BLOCK_NOT_FOUND") return; // the indexer is still reading, so try again in the next round
  if (code === "NO_RECIPIENTS") {
    await saveJob(db, key, job, { state: "rolled_over", epochId, periodEnd, lastErrorCode: code });
    if (order.pool < maxPoolOf(config, policy.asset)) return; // more funds may help
    reportHold(context, { address: distributor, asset: policy.asset }, order.pool, { code, reason: `${reason}, and more funds would not change that` });
    return;
  }
  /** `culprit` is a token that nobody should trust any more. An operator who releases the job takes both back, so both are stored or nothing. */
  const hold = async (holdCode: HoldCode, culprit: Address | null = null) => {
    const nextRunAt = later(attempt, 10 * MINUTE, LONGEST_PAUSE);
    await db.transaction(async (tx) => {
      await saveJob(tx, key, job, { state: "held", epochId, periodEnd, attempt, lastErrorCode: holdCode, lastError: reason, nextRunAt });
      if (culprit !== null) await tx.update(tokens).set({ status: "unreliable" }).where(eq(tokens.address, culprit));
    });
    reportHold(context, { address: distributor, asset: policy.asset }, order.pool, { code: holdCode, reason });
  };
  if (code === "CAPACITY_EXCEEDED") {
    await hold(code);
    return;
  }
  if (code === "RECONCILIATION_FAILED" && policy.mode === "holders-twab") {
    log.warn({ err: error, distributor, token: policy.token }, "the transfers of a token don't add up to its balances");
    if (job.lastErrorCode === code) {
      await hold(code, policy.token);
      return;
    }
    // An RPC may have left something out. Only a second failure says something about the token.
    await createTransferStore(db).forget(policy.token);
    await saveJob(db, key, job, { state: "building", epochId, periodEnd, attempt, lastErrorCode: code, lastError: reason });
    return;
  }
  log.warn({ err: error, distributor }, "could not compute an epoch");
  await saveJob(db, key, job, {
    state: job.state === "held" ? "held" : "building", epochId, periodEnd, attempt, lastErrorCode: job.lastErrorCode, lastError: reason,
    nextRunAt: later(attempt, 15_000, PAUSE_AFTER_FAILURE),
  });
  reportFailures(context, { address: distributor, asset: policy.asset }, order.pool, { attempt, reason });
}

/** Looks after an epoch that was computed, but is not on the chain yet. */
async function followProposal(context: Publisher, state: DistributorState, key: JobKey, job: JobRow): Promise<void> {
  const { db, outbox, log } = context;
  const { epochId, dataHash } = job;
  if (epochId === null || dataHash === null) throw new Error(`the job of ${key.distributor} was built without an epoch`);
  const tx = await outbox.find(proposePurpose(key.distributor, epochId, dataHash));
  if (tx !== null && tx.status !== "failed") return; // on its way, or the indexer is about to see it
  const reason = tx?.error ?? "the proposal was lost";
  log.warn({ distributor: key.distributor, epochId, reason }, "a proposal failed, computing the epoch again");
  const attempt = job.attempt + 1;
  await db.transaction(async (transaction) => {
    await removeLedger(transaction, { distributor: key.distributor, epochId, dataHash });
    await saveJob(transaction, key, job, {
      state: "building", epochId: epochId > 1 ? epochId - 1 : null, attempt, lastError: reason, nextRunAt: later(attempt, 15_000, 10 * MINUTE),
    });
  });
  reportFailures(context, state, state.available, { attempt, reason });
}
