// Keeps an eye on the size of the database. When its volume is full, nothing works any more, so
// epochs that take much space for what they pay out have to wait before that happens.
import type { Db } from "@azara/db";
import { AzaraError } from "@azara/protocol";
import type { Service } from "@azara/shared";
import { sql } from "drizzle-orm";

const GIGABYTE = 1_000_000_000;
const ALARM_ABOVE = 0.7;

/**
 * What one epoch may take while more than a share of the space is in use: `least` bytes whatever it
 * pays out, and more the closer it gets to the limit per epoch. The largest epoch of docs/02 section 7
 * takes 75 megabytes. Anybody can have a ledger with hundreds of thousands of transfers stored for next
 * to nothing, so without this a stranger could fill the space of everybody within days.
 */
const ALLOWANCES = [
  { above: 0.97, least: 0, full: 0 },
  { above: 0.9, least: 10_000, full: 75_000_000 },
  { above: ALARM_ABOVE, least: 100_000, full: 750_000_000 },
];

export type Space = {
  /** Raises an alarm when there is little left. */
  look(alert: Service<unknown>["alert"]): Promise<void>;
  /** Throws CAPACITY_EXCEEDED when an epoch takes too many bytes for its pool, which is given in millionths of the limit. */
  require(bytes: number, pool: bigint): Promise<void>;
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
    async require(bytes, pool) {
      const share = await used();
      const allowance = ALLOWANCES.find(({ above }) => share > above);
      if (allowance === undefined || bytes <= allowance.least + (allowance.full * Number(pool)) / 1_000_000) return;
      const percent = Math.round(share * 100);
      throw new AzaraError("CAPACITY_EXCEEDED", `the database is ${percent}% full, and the epoch would take ${bytes} bytes, which is too much for its pool`);
    },
  };
}
