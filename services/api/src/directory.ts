import { readSetting } from "@azara/db";
import type { Db } from "@azara/db";
import { distributors } from "@azara/db/schema";
import { AzaraError } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { ApiContext } from "./context.ts";
import type { DistributorRow } from "./policies.ts";

/**
 * What the directory and the statistics show. Anybody can create a distributor for a worthless
 * token with a well-known name, so only the assets that Azara checked are listed. Everything else
 * can still be opened by its address.
 */
export async function isListed({ config, db, hidden }: ApiContext): Promise<SQL | undefined> {
  const setting = await readSetting(db, "hidden_distributors");
  const left = [...hidden, ...(setting?.addresses ?? [])].map((address) => address.toLowerCase() as Address);
  return and(
    inArray(distributors.asset, config.assets.map(({ address }) => address)),
    left.length === 0 ? undefined : notInArray(distributors.address, left),
  );
}

/** Throws DISTRIBUTOR_NOT_FOUND for an address at which Azara's factory made none. */
export async function readDistributor(db: Db, address: Address): Promise<DistributorRow> {
  const [row] = await db.select().from(distributors).where(eq(distributors.address, address));
  if (row === undefined) throw new AzaraError("DISTRIBUTOR_NOT_FOUND");
  return row;
}
