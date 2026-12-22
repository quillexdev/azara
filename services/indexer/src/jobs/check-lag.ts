// Says when what is stored falls behind the chain. This is a task of its own, because the one that
// follows the chain can hang, and then nobody else would notice.
import type { Db } from "@azara/db";
import { chainHead } from "@azara/db/schema";
import type { Service } from "@azara/shared";

const LATE_SECONDS = 300n;

export async function checkLag({ db, alert }: { db: Db; alert: Service<unknown>["alert"] }, now = Date.now()): Promise<void> {
  const [head] = await db.select({ time: chainHead.latestTime }).from(chainHead);
  if (head === undefined) return; // it has only just begun
  const behind = BigInt(Math.floor(now / 1_000)) - head.time;
  if (behind > LATE_SECONDS) alert("INDEXER_LAG", `the newest block that is stored is ${behind} seconds old`);
}
