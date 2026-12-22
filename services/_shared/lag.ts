// Says when the indexer falls behind the chain. The publisher asks, because an indexer that hangs or
// doesn't run can't raise an alarm itself.
import type { Db } from "@azara/db";
import { chainHead } from "@azara/db/schema";
import type { Service } from "./service.ts";

const LATE_SECONDS = 300n;

/** `now` is the time of the newest block of an RPC, so one that stands still causes no alarm about the indexer. */
export async function checkLag({ db, alert }: { db: Db; alert: Service<unknown>["alert"] }, now: bigint): Promise<void> {
  const [head] = await db.select({ time: chainHead.latestTime }).from(chainHead);
  if (head === undefined) return; // it has only just begun
  const behind = now - head.time;
  if (behind > LATE_SECONDS) alert("INDEXER_LAG", "the indexer is more than five minutes behind the chain", { behindSeconds: Number(behind) });
}
