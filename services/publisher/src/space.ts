// Keeps an eye on the size of the database. When its volume is full, nothing works any more,
// so epochs that take much space have to wait before that happens.
import type { Db } from "@azara/db";
import { AzaraError } from "@azara/protocol";
import type { Service } from "@azara/shared";
import { sql } from "drizzle-orm";

const GIGABYTE = 1_000_000_000;
const ALARM_ABOVE = 0.7;
const HOLD_ABOVE = 0.9;
/** An epoch with this many recipients takes less than a megabyte. */
const SMALL_EPOCH = 1_000;

export type Space = {
  /** Raises an alarm when there is little left. */
  look(alert: Service<unknown>["alert"]): Promise<void>;
  /** Throws CAPACITY_EXCEEDED when there is no room for an epoch with this many recipients. */
  require(recipients: number): Promise<void>;
};

/** `gigabytes` is what the database may use. The volume also has to hold its write-ahead log. */
export function createSpace(db: Db, gigabytes: number): Space {
  const used = async () => {
    const { rows } = await db.execute<{ bytes: string }>(sql`select pg_database_size(current_database())::text as bytes`);
    return Number(rows[0]?.bytes) / (gigabytes * GIGABYTE);
  };
  return {
    async look(alert) {
      const share = await used();
      if (share > ALARM_ABOVE) alert("LOW_SPACE", "the database uses more than 70% of its space", { percent: Math.round(share * 100) });
    },
    async require(recipients) {
      if (recipients <= SMALL_EPOCH || (await used()) <= HOLD_ABOVE) return;
      throw new AzaraError("CAPACITY_EXCEEDED", `there is no room for the shares of ${recipients} recipients, because the database is almost full`);
    },
  };
}
