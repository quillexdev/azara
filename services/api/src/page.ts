// Lists come in pages. A cursor holds the sort key of the last item, so new items at the top
// never make a page repeat or skip one.
import type { Db } from "@azara/db";
import { chainHead } from "@azara/db/schema";
import { AzaraError, toJson } from "@azara/protocol";
import { sql } from "drizzle-orm";
import type { SQL, SQLWrapper } from "drizzle-orm";
import { z } from "zod";

export const pageQuery = {
  limit: z.coerce.number().int().min(1).max(100).default(25).meta({ description: "How many items to return." }),
  cursor: z.string().max(500).optional().meta({ description: "`nextCursor` of the page before. Leave it out for the first page." }),
};

/** Parts of a sort key as they travel in a cursor. Each fits its column, so Postgres never refuses one. */
export const keyPart = {
  int32: z.int32().nonnegative(),
  int64: z.string().regex(/^\d{1,18}$/).transform(BigInt),
  uint256: z.string().regex(/^\d{1,78}$/).transform(BigInt),
  address: z.string().regex(/^0x[0-9a-f]{40}$/),
};

/** Reads and writes the cursors of one list. `key` describes the columns it is sorted by. */
export function createPager<Key extends z.ZodType<readonly unknown[], readonly unknown[]>>(key: Key) {
  return {
    /** The sort key to go on after, or null for the first page. */
    after(cursor: string | undefined): z.output<Key> | null {
      if (cursor === undefined) return null;
      const parsed = key.safeParse(parseJson(Buffer.from(cursor, "base64url").toString("utf8")));
      if (!parsed.success) throw new AzaraError("BAD_REQUEST", "cursor: use the nextCursor of the page before");
      return parsed.data;
    },
    /** `rows` holds one more than `limit` when another page follows. */
    cut<Row>(rows: readonly Row[], limit: number, keyOf: (row: Row) => z.output<Key>): { rows: Row[]; nextCursor: string | null } {
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const isLast = rows.length <= limit || last === undefined;
      return { rows: page, nextCursor: isLast ? null : Buffer.from(toJson(keyOf(last))).toString("base64url") };
    },
  };
}

/** What follows `key` in a list that is sorted by `columns`, all of them falling. */
export function behind(columns: readonly SQLWrapper[], key: readonly unknown[] | null): SQL | undefined {
  if (key === null) return undefined;
  const row = (values: readonly unknown[]) => sql.join(values.map((value) => sql`${value}`), sql`, `);
  return sql`(${row(columns)}) < (${row(key)})`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null; // no key accepts this
  }
}

export type Head = { latestBlock: bigint; latestTime: bigint; safeBlock: bigint; safeTime: bigint };

/** Before the indexer has seen any block. */
export const NO_HEAD: Head = { latestBlock: 0n, latestTime: 0n, safeBlock: 0n, safeTime: 0n };

/** The newest blocks that the indexer knows. */
export async function readHead(db: Db): Promise<Head> {
  const [head] = await db.select().from(chainHead);
  return head ?? NO_HEAD;
}

/**
 * The block that an answer describes. Read the head before the rows, or together with them: the
 * indexer stores both in one step, so the rows are never older than the head.
 */
export function asOf({ latestBlock, latestTime }: Head): { asOfBlock: string; asOfTime: number } {
  return { asOfBlock: String(latestBlock), asOfTime: Number(latestTime) };
}
