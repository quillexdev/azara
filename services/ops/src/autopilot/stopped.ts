// Which epochs of Azara's own distributors were stopped for a reason that somebody has to look at.
import { faultOf } from "@azara/db";
import type { CancelledAs, Db } from "@azara/db";
import { distributors, epochs, reviews } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import { and, asc, eq, inArray, isNotNull, lte, or, sql } from "drizzle-orm";

export type Stopped = { distributor: Address; id: number; by: CancelledAs };

/**
 * Leaves out what the publisher puts right without any help: a proposal that nobody answered in
 * time, and one that the attester stopped only because of money that arrived right before it. A
 * launch must not end because of something that anybody can do.
 *
 * An epoch that was still in time is another matter. The publisher only cancels one that it can't
 * account for, and otherwise somebody else has done that with its key.
 */
export async function findStopped(db: Db, addresses: readonly Address[]): Promise<Stopped[]> {
  // Anybody can cancel a proposal that is late. The contract compares in the same way.
  const wasInTime = or(isNotNull(epochs.attestTx), lte(epochs.cancelledAt, sql`${epochs.proposedAt} + ${distributors.staleAfter}`));
  const needsLook = or(inArray(epochs.cancelledAs, ["issuer", "attester"]), and(eq(epochs.cancelledAs, "publisher"), wasInTime));
  const rows = await db
    .select({ distributor: epochs.distributor, id: epochs.id, by: epochs.cancelledAs, checks: reviews.checks })
    .from(epochs)
    .innerJoin(distributors, eq(distributors.address, epochs.distributor))
    .leftJoin(reviews, and(eq(reviews.distributor, epochs.distributor), eq(reviews.epochId, epochs.id), eq(reviews.dataHash, epochs.dataHash)))
    .where(and(inArray(epochs.distributor, [...addresses]), needsLook))
    .orderBy(asc(epochs.distributor), asc(epochs.id));
  return rows.flatMap(({ distributor, id, by, checks }) =>
    by === null || (by === "attester" && faultOf(checks) === "money") ? [] : [{ distributor, id, by }]);
}
