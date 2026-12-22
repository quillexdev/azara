import type { epochs } from "@azara/db/schema";
import type { Policy } from "@azara/protocol";
import type { EpochState } from "@azara/protocol/api";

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

/** What every answer about an epoch has in common. `policy` holds the rules it was computed with. */
export function describeEpoch(row: EpochRow, policy: Policy | null, staleAfter: bigint, now: bigint) {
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
  };
}
