// Distributors that only test something are left out of the public directory and the statistics.
import { readSetting, writeSetting } from "@azara/db";
import type { Db } from "@azara/db";
import type { Address } from "@azara/protocol";
import { sql } from "drizzle-orm";

/** Adds these to the hidden ones. Two that do this at the same time wait for each other. */
export async function hideDistributors(db: Db, addresses: readonly Address[]): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('hidden_distributors', 0))`);
    const known = (await readSetting(tx, "hidden_distributors"))?.addresses ?? [];
    await writeSetting(tx, "hidden_distributors", { addresses: [...new Set([...known, ...addresses])].sort() });
  });
}
