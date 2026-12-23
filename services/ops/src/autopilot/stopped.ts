// Which epochs of Azara's own distributors were stopped for a reason that somebody has to look at.
import { faultOf } from "@azara/db";
import type { CancelledAs, Db } from "@azara/db";
import { epochs, reviews } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import { and, asc, eq, inArray } from "drizzle-orm";

export type Stopped = { distributor: Address; id: number; by: CancelledAs };

/**
 * Leaves out what the publisher puts right without any help: a proposal that nobody answered in
 * time, and one that the attester stopped only because of money that arrived right before it. A
 * launch must not end because of something that anybody can do.
 */
export async function findStopped(db: Db, distributors: readonly Address[]): Promise<Stopped[]> {
  const rows = await db
    .select({ distributor: epochs.distributor, id: epochs.id, by: epochs.cancelledAs, checks: reviews.checks })
    .from(epochs)
    .leftJoin(reviews, and(eq(reviews.distributor, epochs.distributor), eq(reviews.epochId, epochs.id), eq(reviews.dataHash, epochs.dataHash)))
    .where(and(inArray(epochs.distributor, [...distributors]), inArray(epochs.cancelledAs, ["issuer", "attester"])))
    .orderBy(asc(epochs.distributor), asc(epochs.id));
  return rows.flatMap(({ distributor, id, by, checks }) =>
    by === null || (by === "attester" && faultOf(checks) === "money") ? [] : [{ distributor, id, by }]);
}
