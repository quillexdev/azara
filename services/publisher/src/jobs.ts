// Where the publisher keeps what it knows between two rounds, and after a restart.
import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import type { DistributorState } from "@azara/chain/distributor";
import { chunk } from "@azara/db";
import type { Db, Tx } from "@azara/db";
import { distributors, epochJobs, epochs, ledgers, payouts, policies } from "@azara/db/schema";
import { writeResult } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { and, eq, inArray, sql } from "drizzle-orm";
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

export async function readJob(db: Db, { distributor, periodStart }: JobKey): Promise<JobRow | null> {
  const [row] = await db
    .select()
    .from(epochJobs)
    .where(and(eq(epochJobs.distributor, distributor), eq(epochJobs.periodStart, periodStart)));
  return row ?? null;
}

type JobChange = Pick<JobRow, "state" | "epochId"> &
  Partial<Pick<JobRow, "periodEnd" | "dataHash" | "attempt" | "lastErrorCode" | "lastError" | "nextRunAt">>;

/** Replaces everything that is known about a job. Writes nothing when nothing changed. */
export async function saveJob(db: Db | Tx, key: JobKey, change: JobChange): Promise<void> {
  const values = {
    periodEnd: null, dataHash: null, attempt: 0, lastErrorCode: null, lastError: null, nextRunAt: new Date(), ...change,
  };
  const { state, epochId, periodEnd, dataHash, attempt, lastErrorCode, lastError } = epochJobs;
  await db
    .insert(epochJobs)
    .values({ ...key, ...values })
    .onConflictDoUpdate({
      target: [epochJobs.distributor, epochJobs.periodStart],
      set: { ...values, updatedAt: sql`now()` },
      setWhere: sql`(${state}, ${epochId}, ${periodEnd}, ${dataHash}, ${attempt}, ${lastErrorCode}, ${lastError})
        is distinct from (excluded.state, excluded.epoch_id, excluded.period_end, excluded.data_hash, excluded.attempt,
          excluded.last_error_code, excluded.last_error)`,
    });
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

/** Who cancelled the newest epoch. Null when nobody did, or while the indexer has not seen it. */
export async function readCancellation(db: Db, { address, last }: DistributorState): Promise<Cancellation | null> {
  if (last?.status !== "Cancelled") return null;
  const cancelled = await db
    .select({ id: epochs.id, by: epochs.cancelledAs })
    .from(epochs)
    .where(and(eq(epochs.distributor, address), eq(epochs.periodStart, last.periodStart), eq(epochs.status, "cancelled")));
  const by = cancelled.find(({ id }) => BigInt(id) === last.id)?.by;
  if (by === undefined || by === null) return null;
  return { by, rejections: cancelled.filter((epoch) => epoch.by === "attester").length };
}

/** Compresses a ledger and its result. Slow for a large one, so it happens before the transaction. */
export async function packLedger({ bytes, result }: BuiltEpoch): Promise<typeof ledgers.$inferInsert> {
  const [bodyGzip, resultGzip] = await Promise.all([gzip(bytes), gzip(writeResult(result))]);
  return { dataHash: result.dataHash, bodyGzip, rawBytes: bytes.length, resultGzip, tree: result.tree.nodes };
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
