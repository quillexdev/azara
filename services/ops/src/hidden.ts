// Distributors that only test something are left out of the public directory and the statistics.
import { readSetting, writeSetting } from "@azara/db";
import type { Db } from "@azara/db";
import { epochs } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import { and, count, gte, inArray, lte, notInArray, sql } from "drizzle-orm";

/** Adds these to the hidden ones. Two that do this at the same time wait for each other. */
export async function hideDistributors(db: Db, addresses: readonly Address[]): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('hidden_distributors', 0))`);
    const known = (await readSetting(tx, "hidden_distributors"))?.addresses ?? [];
    await writeSetting(tx, "hidden_distributors", { addresses: [...new Set([...known, ...addresses])].sort() });
  });
}

/** How many of the others have opened at least two epochs by now. The goal is in docs/01 section 7. */
export async function countActive(db: Db, now: bigint): Promise<number> {
  const hidden = (await readSetting(db, "hidden_distributors"))?.addresses ?? [];
  const active = await db
    .select({ distributor: epochs.distributor })
    .from(epochs)
    .where(and(notInArray(epochs.distributor, hidden), inArray(epochs.status, ["review", "closed"]), lte(epochs.claimableAt, now)))
    .groupBy(epochs.distributor)
    .having(gte(count(), 2));
  return active.length;
}
