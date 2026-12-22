// Deletes what nobody can ask for any more.
import type { TransferStore } from "@azara/chain/balances";
import type { BlockTime } from "@azara/chain/blocks";
import { compactTransfers } from "@azara/chain/transfers";
import type { Db } from "@azara/db";
import { distributors, epochs, opsRuns, policies } from "@azara/db/schema";
import { sql } from "drizzle-orm";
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
  for (const token of await followedTokens(db)) {
    const next = await store.nextBlock(token);
    if (next === null) continue;
    const needed = await neededFrom(db, client, token, safe);
    await compactTransfers(store, token, needed < next ? needed : next, WORTH_SUMMING_UP).catch((error: unknown) =>
      giveUpOn(db, store, token, error),
    );
  }
}
