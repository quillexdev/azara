// Values that one service writes and another one reads, by name.
import type { Costs, Gate, Notice, PeerLaunchResponse } from "@azara/protocol/api";
import type { Address } from "@azara/protocol";
import { eq, sql } from "drizzle-orm";
import type { Db, Tx } from "./client.ts";
import { settings } from "./schema.ts";

export type Settings = {
  /** Production stays closed until the first small epoch was paid out. Written by `ops`. */
  site_open: { open: boolean };
  /** Shown on every page while it is there. Written by `ops notice`. */
  notice: Notice;
  /** Distributors that the directory and the statistics leave out, such as those of the test suites. */
  hidden_distributors: { addresses: Address[] };
  /** The last check of everything that mainnet requires. It counts only for `commit`. Written by `ops`. */
  gate: Gate & { commit: string };
  /**
   * What the Treasury has and needs. Written by `ops` every minute until the contracts exist. While it
   * is hidden, nobody should pay, so nobody may see it. `ops` still needs it, because the amount may
   * not change once somebody has paid a part of it.
   */
  funding: { address: Address; requiredWei: string; costs: Costs; balanceWei: string; checkedAt: number; isHidden?: true };
  /** What the other environment said last. Written by `ops`. */
  peer: PeerLaunchResponse & { receivedAt: number };
};

/** Null while nothing was stored. */
export async function readSetting<Key extends keyof Settings>(db: Db | Tx, key: Key): Promise<Settings[Key] | null> {
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, key));
  return row === undefined ? null : (row.value as Settings[Key]);
}

export async function writeSetting<Key extends keyof Settings>(db: Db | Tx, key: Key, value: Settings[Key]): Promise<void> {
  await db
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: sql`now()` } });
}

export async function deleteSetting(db: Db | Tx, key: keyof Settings): Promise<void> {
  await db.delete(settings).where(eq(settings.key, key));
}
