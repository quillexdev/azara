import type { Db } from "@azara/db";
import { epochJobs, epochs } from "@azara/db/schema";
import type { Hex, Policy } from "@azara/protocol";
import type { EpochState } from "@azara/protocol/api";
import { and, desc, eq, exists, inArray, lt, ne, or } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

export type EpochRow = typeof epochs.$inferSelect;

/**
 * The status at the time of the newest block, exactly like `statusOf` in AzaraDistributor.sol.
 * The database holds only what an event has changed, and no event says that time has passed.
 */
export function epochState(
  { status, proposedAt, claimableAt, expiresAt }: Pick<EpochRow, "status" | "proposedAt" | "claimableAt" | "expiresAt">,
  staleAfter: bigint,
  now: bigint,
): EpochState {
  if (status === "proposed") return now > proposedAt + staleAfter ? "stale" : "proposed";
  if (status !== "review") return status;
  if (claimableAt === null || now < claimableAt) return "review";
  return expiresAt === null || now < expiresAt ? "open" : "ended";
}

const earlier = alias(epochs, "earlier");

/**
 * To join with `epochs`: the last epoch before each one that wasn't cancelled. By the contract a cancelled epoch
 * has the same rules as the one that takes its place, so both are the first by new rules.
 */
export function epochBefore(db: Db) {
  return db
    .select({ id: earlier.id, policyHash: earlier.policyHash })
    .from(earlier)
    .where(and(eq(earlier.distributor, epochs.distributor), lt(earlier.id, epochs.id), ne(earlier.status, "cancelled")))
    .orderBy(desc(earlier.id))
    .limit(1)
    .as("before");
}

/**
 * The jobs whose period waits for its issuer, who has stopped the epoch. The publisher notes that in its next
 * round, up to half a minute later. Until then, the job still says that the epoch was proposed.
 */
export function waitsForIssuer(db: Db): SQL | undefined {
  const stopped = db
    .select({ id: epochs.id })
    .from(epochs)
    .where(and(eq(epochs.distributor, epochJobs.distributor), eq(epochs.id, epochJobs.epochId), eq(epochs.cancelledAs, "issuer")));
  return or(
    and(eq(epochJobs.state, "held"), eq(epochJobs.lastErrorCode, "CANCELLED_BY_ISSUER")),
    and(inArray(epochJobs.state, ["built", "proposed"]), exists(stopped)),
  );
}

type Found = { epoch: EpochRow; before: { id: number; policyHash: Hex } | null };

/** What every answer about an epoch has in common. `policy` holds the rules it was computed with. */
export function describeEpoch({ epoch: row, before }: Found, policy: Policy | null, staleAfter: bigint, now: bigint) {
  return {
    id: row.id,
    status: epochState(row, staleAfter, now),
    periodStart: Number(row.periodStart),
    periodEnd: Number(row.periodEnd),
    periodsCovered: policy === null ? 1 : Number((row.periodEnd - row.periodStart) / BigInt(policy.periodSeconds)),
    pool: String(row.pool),
    total: String(row.total),
    claimed: String(row.claimed),
    recipients: Number(row.recipients),
    claimedCount: row.claimedCount,
    proposedAt: Number(row.proposedAt),
    claimableAt: row.claimableAt === null ? null : Number(row.claimableAt),
    expiresAt: row.expiresAt === null ? null : Number(row.expiresAt),
    rulesChangedAfter: before === null || before.policyHash === row.policyHash ? null : before.id,
  };
}
