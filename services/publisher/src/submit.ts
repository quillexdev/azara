// One round of the publisher: looks at every distributor it serves, and proposes the epochs
// that are due. Whatever a round leaves behind, the next one goes on from there.
import { blockTime, safeBlock } from "@azara/chain/blocks";
import type { BlockFinder, BlockTime } from "@azara/chain/blocks";
import { isFullPool, ledgerUrl, maxPoolOf, weighAmount } from "@azara/chain/config";
import type { ChainConfig } from "@azara/chain/config";
import { policyHashFor, readDistributor } from "@azara/chain/distributor";
import type { DistributorState } from "@azara/chain/distributor";
import { findSpan, partOf } from "@azara/chain/snapshot";
import type { Rounds } from "@azara/chain/turns";
import type { Outbox, OutboxTx, TxIntent } from "@azara/chain/tx";
import { chunk, createOutboxStore, createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { distributors, splitters, tokens } from "@azara/db/schema";
import { AzaraError } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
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
  packLedger, readCancellation, readJob, readPolicy, removeLedger, saveJob, servedBy, settleJobs, sizeOf, storeLedger,
} from "./jobs.ts";
import type { JobKey, JobRow } from "./jobs.ts";
import { plan } from "./plan.ts";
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

type Request = Pick<OutboxTx, "to" | "data" | "value" | "createdAt">;

/**
 * Has the last word before a transaction is signed. Tells why not, or null. The API writes into
 * the same database, so what stands there is no reason to use this key for anything but the four
 * calls that it exists for, at contracts that one of Azara's factories knows.
 */
export async function refuse(
  { db, client, config }: Pick<Publisher, "db" | "client" | "config">, { to, data, value, createdAt }: Request,
): Promise<string | null> {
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
  if (call.functionName !== "propose" || Date.now() - createdAt.getTime() < FRESH_FOR_MS) return null;
  const read = { abi: distributorAbi, address: to } as const;
  const [available, asset] = await Promise.all([
    client.readContract({ ...read, functionName: "available" }),
    client.readContract({ ...read, functionName: "asset" }),
  ]);
  return isFullPool(call.pool, available, maxPoolOf(config, asset.toLowerCase() as Address)) ? null : "more funds have arrived while it waited";
}

type Call = { functionName: "cancel" | "close" | "release" } | { functionName: "propose"; pool: bigint };

/** What the publisher's transactions can ask for. Null for anything else. */
function readCall(data: Hex): Call | null {
  try {
    const { functionName, args } = decodeFunctionData({ abi: [...distributorAbi, ...splitterAbi], data });
    if (functionName === "propose") return { functionName, pool: args[0].pool };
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
  const isOver = () => signal.aborted;
  const noteFailure = (error: unknown, distributor: Address | undefined) => {
    log.warn({ err: error, distributor }, "could not serve a distributor");
  };
  const due: DistributorState[] = [];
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
        if (read.status === "rejected") throw read.reason;
        noteSilence(context, read.value, latest.timestamp);
        const step = await findStep(context, read.value, safe);
        if (step?.next.action === "build") due.push(read.value);
        else if (step !== null) await take(context, step, safe, signal);
      } catch (error) {
        if (isOver()) return seen;
        noteFailure(error, part[i]?.address);
      }
    }
  }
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

/** Raises an alarm about a proposal that nobody answers. The attester itself can't do that when it is down. */
function noteSilence({ alert }: Publisher, { address, last, staleAfter }: DistributorState, now: bigint): void {
  if (last?.status !== "Proposed") return;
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
      await saveJob(db, key, { state: "held", epochId, lastErrorCode: next.code, lastError: next.reason });
      if (next.code !== "CANCELLED_BY_ISSUER") reportHold(context, state, state.available, next);
      return;
    case "release":
      await saveJob(db, key, { state: "building", epochId });
      return;
    case "try again": {
      const { readAgain, pauses } = next;
      log.warn({ distributor: state.address, epochId, readAgain, pauses }, "the attester rejected an epoch, computing it again");
      context.finder.forget();
      if (readAgain) {
        const policy = await readPolicy(db, state.last?.policyHash ?? state.policyHash);
        if (policy?.mode === "holders-twab") await createTransferStore(db).forget(policy.token);
      }
      await saveJob(db, key, { state: "building", epochId, ...(pauses === 0 ? {} : { nextRunAt: later(pauses - 1, MINUTE, 60 * MINUTE) }) });
      return;
    }
    case "roll over":
      await saveJob(db, key, { state: "rolled_over", epochId, periodEnd: next.periodEnd });
      return;
    case "build":
      await buildAndPropose(context, { key, job, order: next.order, over: next.over, onlyIfTooMany: next.onlyIfTooMany, epochId, safe }, signal);
  }
}

/** Raises an alarm about funds that can't be paid out, unless there are next to none. */
function reportHold(
  { config, alert }: Publisher, { address, asset }: Pick<DistributorState, "address" | "asset">, funds: bigint,
  { code, reason }: { code: HoldCode | null; reason: string },
): void {
  if (weighAmount(config, asset, funds) < WORTH_A_LOOK) return;
  // The reason can name amounts and blocks, which are others at every attempt.
  alert("EPOCH_HELD", `the next epoch of ${address} waits: ${reason}`, { distributor: address, code }, `${address} ${code ?? "failed"}`);
}

type Build = {
  key: JobKey; job: JobRow | null; order: EpochOrder; over: bigint; onlyIfTooMany: boolean; epochId: number | null; safe: BlockTime;
};

async function buildAndPropose(context: Publisher, build: Build, signal: AbortSignal): Promise<void> {
  const { db, client, config, outbox, finder, log } = context;
  const { chainId, maxTransfers, maxRecipients } = config;
  const { key, job, over, onlyIfTooMany, epochId, safe } = build;
  const { distributor, periodStart, periodEnd, policy } = build.order;
  // A held job keeps saying so until another attempt has worked.
  const isHeld = job?.state === "held" && (job.lastErrorCode === "CAPACITY_EXCEEDED" || job.lastErrorCode === "RECONCILIATION_FAILED");
  if (!isHeld && (job?.state !== "building" || job.periodEnd !== periodEnd)) {
    await saveJob(db, key, {
      state: "building", epochId, periodEnd,
      ...(job?.state === "building" ? { attempt: job.attempt, lastErrorCode: job.lastErrorCode, lastError: job.lastError } : {}),
    });
  }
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
      await saveJob(db, key, { state: "rolled_over", epochId, periodEnd });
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
    if (signal.aborted) throw error;
    const isNobodyPaid = error instanceof AzaraError && error.code === "NO_RECIPIENTS";
    // More time would not help, because the epoch can't grow. Below the minimum, nobody expects a payout.
    const problem = isNobodyPaid && covered < over && !onlyIfTooMany
      ? new AzaraError("CAPACITY_EXCEEDED", `only ${covered} of ${over} periods fit into one epoch, and their part of the funds is too small to pay anybody`)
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
    await saveJob(tx, key, { state: "built", epochId, periodEnd, dataHash, attempt: job?.attempt ?? 0 });
    await createOutboxStore(tx).enqueue(outbox.sender, proposalOf(context, order, built));
  });
}

/** Decides what a failed attempt means for the job. */
async function noteProblem(context: Publisher, { key, job, order, epochId }: Build, error: unknown): Promise<void> {
  const { db, config, log } = context;
  const { distributor, periodEnd, policy } = order;
  const attempt = (job?.attempt ?? 0) + 1;
  const code = error instanceof AzaraError ? error.code : null;
  const reason = reasonOf(error);
  if (code === "BLOCK_NOT_FOUND") return; // the indexer is still reading, so try again in the next round
  if (code === "NO_RECIPIENTS") {
    await saveJob(db, key, { state: "rolled_over", epochId, periodEnd, lastErrorCode: code });
    if (order.pool < maxPoolOf(config, policy.asset)) return; // more funds may help
    const nobody = "nobody reaches the minimum payout, although it would pay out as much as one epoch can";
    reportHold(context, { address: distributor, asset: policy.asset }, order.pool, { code: null, reason: nobody });
    return;
  }
  const hold = async (holdCode: HoldCode) => {
    const nextRunAt = later(attempt, 10 * MINUTE, LONGEST_PAUSE);
    await saveJob(db, key, { state: "held", epochId, periodEnd, attempt, lastErrorCode: holdCode, lastError: reason, nextRunAt });
    reportHold(context, { address: distributor, asset: policy.asset }, order.pool, { code: holdCode, reason });
  };
  if (code === "CAPACITY_EXCEEDED") {
    await hold(code);
    return;
  }
  if (code === "RECONCILIATION_FAILED" && policy.mode === "holders-twab") {
    log.warn({ err: error, distributor, token: policy.token }, "the transfers of a token don't add up to its balances");
    if (job?.lastErrorCode === code) {
      await db.update(tokens).set({ status: "unreliable" }).where(eq(tokens.address, policy.token));
      await hold(code);
      return;
    }
    // An RPC may have left something out. Only a second failure says something about the token.
    await createTransferStore(db).forget(policy.token);
    await saveJob(db, key, { state: "building", epochId, periodEnd, attempt, lastErrorCode: code, lastError: reason });
    return;
  }
  log.warn({ err: error, distributor }, "could not compute an epoch");
  await saveJob(db, key, {
    state: job?.state === "held" ? "held" : "building", epochId, periodEnd, attempt, lastErrorCode: job?.lastErrorCode ?? null, lastError: reason,
    nextRunAt: later(attempt, 15_000, PAUSE_AFTER_FAILURE),
  });
  if (attempt >= FAILURES_BEFORE_ALARM) {
    reportHold(context, { address: distributor, asset: policy.asset }, order.pool, { code: null, reason: `it could not be computed for an hour, ${reason}` });
  }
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
    await saveJob(transaction, key, {
      state: "building", epochId: epochId > 1 ? epochId - 1 : null, attempt, lastError: reason, nextRunAt: later(attempt, 15_000, 10 * MINUTE),
    });
  });
  if (attempt >= FAILURES_BEFORE_ALARM) {
    reportHold(context, state, state.available, { code: null, reason: `its proposal has failed ${FAILURES_BEFORE_ALARM} times, ${reason}` });
  }
}
