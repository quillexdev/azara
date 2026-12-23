// Where the publisher keeps what it knows between two rounds, and after a restart.
import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import type { DistributorState } from "@azara/chain/distributor";
import { chunk, faultOf } from "@azara/db";
import type { Db, Tx } from "@azara/db";
import { distributors, epochJobs, epochs, ledgers, outboxTxs, payouts, policies, reviews } from "@azara/db/schema";
import { writeResult } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { and, eq, inArray, notExists, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BuiltEpoch } from "./build.ts";
import type { Cancellation } from "./plan.ts";

const gzip = promisify(gzipCallback);

export type JobKey = { distributor: Address; periodStart: bigint };
export type JobRow = typeof epochJobs.$inferSelect;

/** Distributors that name `publisher` on chain and pay an asset that Azara supports. */
export function servedBy(publisher: Address, assets: readonly Address[]): SQL | undefined {
  return and(eq(distributors.publisher, publisher), inArray(distributors.asset, [...assets]));
}

export async function readJob(db: Db | Tx, { distributor, periodStart }: JobKey): Promise<JobRow | null> {
  const [row] = await db
    .select()
    .from(epochJobs)
    .where(and(eq(epochJobs.distributor, distributor), eq(epochJobs.periodStart, periodStart)));
  return row ?? null;
}

type JobChange = Pick<JobRow, "state" | "epochId"> &
  Partial<Pick<JobRow, "periodEnd" | "dataHash" | "attempt" | "lastErrorCode" | "lastError" | "nextRunAt">>;

/** What tells one row of a job from another. */
const CONTENTS = ["state", "epochId", "periodEnd", "dataHash", "attempt", "lastErrorCode", "lastError"] as const;

/** The issuer has asked for another proposal, or an operator has released the job, since the publisher read it. */
export class JobChanged extends Error {}

/**
 * Replaces everything that is known about a job, and returns the new row. `known` is the row that this was decided
 * from, or null when there was none. When it is not the stored one any more, nothing is written, so that no
 * request to go on gets lost. Then it throws JobChanged, and the next round decides again. Writes nothing when
 * nothing changed.
 */
export async function saveJob(db: Db | Tx, key: JobKey, known: JobRow | null, change: JobChange): Promise<JobRow> {
  const values = {
    periodEnd: null, dataHash: null, attempt: 0, lastErrorCode: null, lastError: null, nextRunAt: new Date(), ...change,
  };
  if (known !== null && CONTENTS.every((name) => known[name] === values[name])) return known;
  const { distributor, periodStart, state, epochId, periodEnd, dataHash, attempt, lastErrorCode, lastError } = epochJobs;
  const [saved] = known === null
    ? await db.insert(epochJobs).values({ ...key, ...values }).onConflictDoNothing().returning()
    : await db
        .update(epochJobs)
        .set({ ...values, updatedAt: sql`now()` })
        .where(and(eq(distributor, key.distributor), eq(periodStart, key.periodStart), sql`
          (${state}, ${epochId}, ${periodEnd}, ${dataHash}, ${attempt}, ${lastErrorCode}, ${lastError}) is not distinct from
          (${known.state}, ${known.epochId}, ${known.periodEnd}, ${known.dataHash}, ${known.attempt}, ${known.lastErrorCode}, ${known.lastError})`))
        .returning();
  if (saved === undefined) throw new JobChanged(`the job of ${key.distributor} is no longer what the publisher has read`);
  return saved;
}

/** Takes over what the chain says about the epochs that jobs have proposed. */
export async function settleJobs(db: Db, now: bigint): Promise<void> {
  const state = sql`case
    when ${epochs.status} = 'closed' or (${epochs.status} = 'review' and ${epochs.claimableAt} <= ${now}) then 'done'
    else 'proposed' end`;
  await db
    .update(epochJobs)
    .set({ state: sql`${state}`, updatedAt: sql`now()` })
    .from(epochs)
    .where(and(
      eq(epochs.distributor, epochJobs.distributor), eq(epochs.id, epochJobs.epochId), eq(epochs.dataHash, epochJobs.dataHash),
      inArray(epochJobs.state, ["built", "proposed"]), sql`${epochs.status} <> 'cancelled'`, sql`${epochJobs.state} <> ${state}`,
    ));
}

export async function readPolicy(db: Db, hash: Hex): Promise<Policy | null> {
  const [row] = await db.select({ body: policies.body }).from(policies).where(eq(policies.hash, hash));
  return row?.body ?? null;
}

/**
 * Whether `sender`, which is our key, has cancelled an epoch without us. The outbox knows each of our
 * cancellations by its name before anything is sent.
 */
export function isCancelledWithout(db: Db, sender: Address): SQL | undefined {
  const purpose = sql`'cancel:' || ${epochs.distributor} || ':' || ${epochs.id}`;
  const ours = db.select({ one: sql`1` }).from(outboxTxs).where(and(eq(outboxTxs.purpose, purpose), eq(outboxTxs.sender, sender)));
  return and(eq(epochs.status, "cancelled"), eq(epochs.cancelledBy, sender), notExists(ours));
}

/** Who cancelled the newest epoch, and why. Null when nobody did, or while the indexer has not seen it. */
export async function readCancellation(db: Db, { address, publisher, last }: DistributorState): Promise<Cancellation | null> {
  if (last?.status !== "Cancelled") return null;
  const cancelled = await db
    .select({ id: epochs.id, by: epochs.cancelledAs, checks: reviews.checks, isStrange: sql<boolean>`${isCancelledWithout(db, publisher)}` })
    .from(epochs)
    .leftJoin(reviews, and(eq(reviews.distributor, epochs.distributor), eq(reviews.epochId, epochs.id), eq(reviews.dataHash, epochs.dataHash)))
    .where(and(eq(epochs.distributor, address), eq(epochs.periodStart, last.periodStart), eq(epochs.status, "cancelled")));
  const newest = cancelled.find(({ id }) => BigInt(id) === last.id);
  if (newest === undefined || newest.by === null) return null;
  const rejected = cancelled.filter(({ by }) => by === "attester");
  const forMoney = rejected.filter(({ checks }) => faultOf(checks) === "money").length;
  return {
    by: newest.by, about: faultOf(newest.checks), forMoney, rejections: rejected.length - forMoney,
    unexplained: rejected.filter(({ checks }) => checks === null).length, strange: cancelled.filter(({ isStrange }) => isStrange).length,
  };
}

/** Compresses a ledger and its result. Slow for a large one, so it happens before the transaction. */
export async function packLedger({ bytes, result }: BuiltEpoch): Promise<typeof ledgers.$inferInsert> {
  const [bodyGzip, resultGzip] = await Promise.all([gzip(bytes), gzip(writeResult(result))]);
  return { dataHash: result.dataHash, bodyGzip, rawBytes: bytes.length, resultGzip, tree: result.tree.nodes };
}

/** What one payout takes in its table, with its indexes. */
const BYTES_PER_PAYOUT = 600;

/** About how many bytes an epoch takes in the database. */
export function sizeOf({ bodyGzip, resultGzip, tree }: Awaited<ReturnType<typeof packLedger>>, recipients: number): number {
  return bodyGzip.length + resultGzip.length + tree.length + recipients * BYTES_PER_PAYOUT;
}

/** Stores a ledger with everything that is needed to claim from it. */
export async function storeLedger(
  tx: Tx,
  { distributor, epochId }: { distributor: Address; epochId: number },
  packed: typeof ledgers.$inferInsert,
  { result }: BuiltEpoch,
): Promise<void> {
  // The bytes behind a hash never change, so a row that differs was damaged.
  await tx.insert(ledgers).values(packed).onConflictDoUpdate({ target: ledgers.dataHash, set: packed });
  await tx.delete(payouts).where(and(eq(payouts.distributor, distributor), eq(payouts.epochId, epochId)));
  const rows = result.payouts.map((payout) => ({ distributor, epochId, dataHash: result.dataHash, ...payout }));
  for (const part of chunk(rows)) await tx.insert(payouts).values(part);
}

/** Removes an epoch that never made it to the chain, or that was cancelled there and replaced. */
export async function removeLedger(tx: Tx, { distributor, epochId, dataHash }: { distributor: Address; epochId: number; dataHash: Hex }): Promise<void> {
  await tx.delete(payouts).where(and(eq(payouts.distributor, distributor), eq(payouts.epochId, epochId), eq(payouts.dataHash, dataHash)));
  await tx.delete(ledgers).where(eq(ledgers.dataHash, dataHash));
}
