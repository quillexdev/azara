// Deletes what nobody can ask for any more.
import type { TransferStore } from "@azara/chain/balances";
import type { BlockTime } from "@azara/chain/blocks";
import { compactTransfers } from "@azara/chain/transfers";
import { tokenStream } from "@azara/db";
import type { Db } from "@azara/db";
import { chainCursors, distributors, epochs, opsRuns, policies } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import { like, sql } from "drizzle-orm";
import type { PublicClient } from "viem";
import { followedTokens, giveUpOn, neededFrom } from "../token.ts";

/** Summing up fewer old transfers than this would not save much space. */
const WORTH_SUMMING_UP = 20_000;

export async function prune(
  { db, client, store }: { db: Db; client: PublicClient; store: TransferStore },
  safe: BlockTime,
): Promise<void> {
  // A policy is stored before its distributor exists. Some are never used.
  await db.delete(policies).where(sql`
    ${policies.createdAt} < now() - interval '7 days'
    and ${policies.hash} not in (select ${distributors.policyHash} from ${distributors})
    and ${policies.hash} not in (
      select ${distributors.pendingPolicy} ->> 'policyHash' from ${distributors} where ${distributors.pendingPolicy} is not null
    )
    and ${policies.hash} not in (select ${epochs.policyHash} from ${epochs})`);
  await db.delete(opsRuns).where(sql`${opsRuns.startedAt} < now() - interval '90 days'`);
  const followed = await followedTokens(db);
  const streams = await db
    .select({ stream: chainCursors.stream })
    .from(chainCursors)
    .where(like(chainCursors.stream, tokenStream("0x%")));
  for (const { stream } of streams) {
    const token = stream.slice(tokenStream("0x").length - 2) as Address;
    if (!followed.includes(token)) await store.forget(token);
  }
  for (const token of followed) {
    const next = await store.nextBlock(token);
    if (next === null) continue;
    const needed = await neededFrom(db, client, token, safe);
    await compactTransfers(store, token, needed < next ? needed : next, WORTH_SUMMING_UP).catch((error: unknown) =>
      giveUpOn(db, store, token, error),
    );
  }
}
