// One round of the publisher: looks at every distributor it serves, and proposes the epochs
// that are due. Whatever a round leaves behind, the next one goes on from there.
import { blockTime, safeBlock } from "@azara/chain/blocks";
import type { BlockTime } from "@azara/chain/blocks";
import { isFullPool, maxPoolOf } from "@azara/chain/config";
import type { ChainConfig } from "@azara/chain/config";
import { policyHashFor, readDistributor } from "@azara/chain/distributor";
import type { DistributorState } from "@azara/chain/distributor";
import { findWindow } from "@azara/chain/snapshot";
import type { BlockWindow } from "@azara/chain/snapshot";
import type { Outbox, OutboxTx } from "@azara/chain/tx";
import { chunk, createOutboxStore, createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { distributors, tokens } from "@azara/db/schema";
import { AzaraError } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import type { HoldCode } from "@azara/protocol/errors";
import type { Logger, Service } from "@azara/shared";
import { and, asc, eq } from "drizzle-orm";
import { decodeFunctionData, encodeFunctionData } from "viem";
import type { PublicClient } from "viem";
import { buildEpoch } from "./build.ts";
import type { BuiltEpoch } from "./build.ts";
import {
  packLedger, readCancellation, readJob, readPolicy, removeLedger, saveJob, servedBy, settleJobs, storeLedger,
} from "./jobs.ts";
import type { JobKey, JobRow } from "./jobs.ts";
import { plan, poolOf } from "./plan.ts";
import type { EpochOrder } from "./plan.ts";
import type { Space } from "./space.ts";

const MINUTE = 60_000;
/** Reads that are made at the same moment share one request, and this many still fit into it. */
const READ_TOGETHER = 40;
/** A proposal that waited longer than this may pay out too little by now. The attester excuses twice as long. */
const FRESH_FOR_MS = 5 * MINUTE;

export type Publisher = {
  db: Db;
  client: PublicClient;
  config: ChainConfig;
  outbox: Outbox;
  publicApiUrl: string;
  log: Logger;
  alert: Service<unknown>["alert"];
  space: Space;
  /** Blocks of periods that were already looked up. Losing them costs a few requests. */
  windows: Map<string, BlockWindow>;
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

/** Has the last word before a transaction is signed. Tells why not, or null. */
export async function refuseLate(
  { client, config }: Pick<Publisher, "client" | "config">,
  { purpose, to, data, createdAt }: Pick<OutboxTx, "purpose" | "to" | "data" | "createdAt">,
): Promise<string | null> {
  if (to === null || !purpose.startsWith("propose:") || Date.now() - createdAt.getTime() < FRESH_FOR_MS) return null;
  const { functionName, args } = decodeFunctionData({ abi: distributorAbi, data });
  if (functionName !== "propose") return null;
  const read = { abi: distributorAbi, address: to } as const;
  const [available, asset] = await Promise.all([
    client.readContract({ ...read, functionName: "available" }),
    client.readContract({ ...read, functionName: "asset" }),
  ]);
  const [{ pool }] = args;
  return isFullPool(pool, available, maxPoolOf(config, asset.toLowerCase() as Address)) ? null : "more funds have arrived while it waited";
}

/** Returns how many distributors were looked at. */
export async function publishRound(context: Publisher, signal: AbortSignal): Promise<number> {
  const { db, client, config, outbox, log } = context;
  const latest = await blockTime(client, "latest");
  const safe = await safeBlock(client, config.safeMode);
  await settleJobs(db, latest.timestamp);
  const served = await db
    .select({ address: distributors.address })
    .from(distributors)
    .where(servedBy(outbox.sender, config.assets.map(({ address }) => address)))
    .orderBy(asc(distributors.address));
  for (const part of chunk(served, READ_TOGETHER)) {
    // A new block for each part, because an RPC forgets the state of an old one while others are served.
    const block = await client.getBlockNumber();
    const states = await Promise.allSettled(part.map(({ address }) => readDistributor(client, address, block)));
    for (const [i, read] of states.entries()) {
      signal.throwIfAborted();
      const distributor = part[i]?.address;
      try {
        if (read.status === "rejected") throw read.reason;
        await serve(context, read.value, safe, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        log.warn({ err: error, distributor }, "could not serve a distributor");
      }
    }
  }
  return served.length;
}

/** Does the next thing for one distributor, if there is one. */
async function serve(context: Publisher, state: DistributorState, safe: BlockTime, signal: AbortSignal): Promise<void> {
  const { db, config, outbox, log, alert } = context;
  if (state.publisher !== outbox.sender) return; // the operators changed a moment ago
  const key: JobKey = { distributor: state.address, periodStart: state.nextPeriodStart };
  const epochId = state.last === null ? null : Number(state.last.id);
  const job = await readJob(db, key);
  if (job?.state === "built" && (job.epochId ?? 0) > (epochId ?? 0)) {
    await followProposal(context, key, job);
    return;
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
  switch (next.action) {
    case "wait":
      return;
    case "cancel":
      log.info({ distributor: state.address, epochId: next.epochId.toString() }, "the attester did not answer in time, cancelling the epoch");
      await cancelEpoch(context, state.address, next.epochId);
      await outbox.pump(signal);
      return;
    case "hold":
      await saveJob(db, key, { state: "held", epochId, lastErrorCode: next.code, lastError: next.reason });
      // Anybody can create a distributor that will never pay. It only matters once there is money in it.
      if (next.code !== "CANCELLED_BY_ISSUER" && state.available > 0n) {
        alert("EPOCH_HELD", `the next epoch of ${state.address} waits: ${next.reason}`, { distributor: state.address, code: next.code });
      }
      return;
    case "read again": {
      log.warn({ distributor: state.address, epochId }, "the attester rejected an epoch, reading its transfers again");
      const policy = await readPolicy(db, state.last?.policyHash ?? state.policyHash);
      context.windows.clear();
      if (policy?.mode === "holders-twab") await createTransferStore(db).forget(policy.token);
      await saveJob(db, key, { state: "building", epochId });
      return;
    }
    case "roll over":
      await saveJob(db, key, { state: "rolled_over", epochId, periodEnd: next.periodEnd });
      return;
    case "build":
      if (job !== null && job.nextRunAt.getTime() > Date.now()) return;
      await buildAndPropose(context, { key, job, order: next.order, epochId, safe }, signal);
  }
}

type Build = { key: JobKey; job: JobRow | null; order: EpochOrder; epochId: number | null; safe: BlockTime };

async function buildAndPropose(context: Publisher, build: Build, signal: AbortSignal): Promise<void> {
  const { db, client, config, outbox, log } = context;
  const { key, job, epochId, safe } = build;
  const { distributor, periodStart, periodEnd, policy } = build.order;
  // A held job keeps saying so until another attempt has worked.
  const isHeld = job?.state === "held" && (job.lastErrorCode === "CAPACITY_EXCEEDED" || job.lastErrorCode === "RECONCILIATION_FAILED");
  if (!isHeld && (job?.state !== "building" || job.periodEnd !== periodEnd)) {
    await saveJob(db, key, {
      state: "building", epochId, periodEnd,
      ...(job?.state === "building" ? { attempt: job.attempt, lastErrorCode: job.lastErrorCode, lastError: job.lastError } : {}),
    });
  }
  try {
    if (policy.mode === "holders-twab") {
      const [token] = await db.select({ status: tokens.status }).from(tokens).where(eq(tokens.address, policy.token));
      if (token?.status === "over_capacity") throw new AzaraError("CAPACITY_EXCEEDED", `${policy.token} has too many holders to follow`);
    }
    const name = `${distributor}:${periodStart}:${periodEnd}`;
    const window = context.windows.get(name) ?? (await findWindow(client, { start: periodStart, end: periodEnd }, safe));
    if (context.windows.size > 1_000) context.windows.clear();
    context.windows.set(name, window);
    // Others may have been served since this round began, so look at the money once more.
    const available = await client.readContract({ abi: distributorAbi, address: distributor, functionName: "available" });
    const order = { ...build.order, pool: poolOf(available, maxPoolOf(config, policy.asset)) };
    const built = await buildEpoch({ client, store: createTransferStore(db), chainId: config.chainId }, order, window);
    await context.space.require(built.result.payouts.length);
    if (policy.mode === "holders-twab") {
      // It adds up again, so an earlier failure was not the fault of the token.
      await db.update(tokens).set({ status: "ok" }).where(and(eq(tokens.address, policy.token), eq(tokens.status, "unreliable")));
    }
    await propose(context, build, order, built);
  } catch (error) {
    if (signal.aborted) throw error;
    await noteProblem(context, build, error);
    return;
  }
  log.info({ distributor, epochId: build.order.epochId.toString() }, "computed an epoch");
  await outbox.pump(signal);
}

/** Stores the epoch and the intent to propose it in one step, so that a crash leaves both or none. */
async function propose(context: Publisher, { key, job }: Build, order: EpochOrder, built: BuiltEpoch): Promise<void> {
  const { db, outbox, publicApiUrl } = context;
  const { distributor, pool, periodStart, periodEnd } = order;
  const { input, result } = built;
  const { root, dataHash, total } = result;
  const epochId = Number(order.epochId);
  const data = encodeFunctionData({
    abi: distributorAbi,
    functionName: "propose",
    args: [{
      epochId: order.epochId, root, dataHash, total, pool, periodStart, periodEnd, startBlock: input.startBlock, endBlock: input.endBlock,
      recipients: result.payouts.length, dataURI: `${publicApiUrl}/v1/ledgers/${dataHash}`,
    }],
  });
  const packed = await packLedger(built);
  await db.transaction(async (tx) => {
    await storeLedger(tx, { distributor, epochId }, packed, built);
    await saveJob(tx, key, { state: "built", epochId, periodEnd, dataHash, attempt: job?.attempt ?? 0 });
    await createOutboxStore(tx).enqueue(outbox.sender, { purpose: proposePurpose(distributor, epochId, dataHash), to: distributor, data });
  });
}

/** Decides what a failed attempt means for the job. */
async function noteProblem(context: Publisher, { key, job, order, epochId }: Build, error: unknown): Promise<void> {
  const { db, log, alert } = context;
  const { distributor, periodEnd, policy } = order;
  const attempt = (job?.attempt ?? 0) + 1;
  const code = error instanceof AzaraError ? error.code : null;
  const reason = error instanceof Error ? error.message : String(error);
  if (code === "BLOCK_NOT_FOUND") return; // the indexer is still reading, so try again in the next round
  if (code === "NO_RECIPIENTS") {
    await saveJob(db, key, { state: "rolled_over", epochId, periodEnd, lastErrorCode: code });
    return;
  }
  const hold = async (holdCode: HoldCode) => {
    const nextRunAt = later(attempt, 10 * MINUTE, 6 * 60 * MINUTE);
    await saveJob(db, key, { state: "held", epochId, periodEnd, attempt, lastErrorCode: holdCode, lastError: reason, nextRunAt });
    alert("EPOCH_HELD", `the next epoch of ${distributor} waits: ${reason}`, { distributor, code: holdCode });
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
    nextRunAt: later(attempt, 15_000, 10 * MINUTE),
  });
}

/** Looks after an epoch that was computed, but is not on the chain yet. */
async function followProposal({ db, outbox, log }: Publisher, key: JobKey, job: JobRow): Promise<void> {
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
}
