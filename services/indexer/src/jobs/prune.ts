// Deletes what nobody can ask for any more. Runs once a day.
import type { BlockTime } from "@azara/chain/blocks";
import { createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { distributors, epochs, opsRuns, policies } from "@azara/db/schema";
import { sql } from "drizzle-orm";
import type { PublicClient } from "viem";
import { followedTokens, neededFrom } from "../token.ts";

export async function prune({ db, client }: { db: Db; client: PublicClient }, safe: BlockTime): Promise<void> {
  // A policy is stored before its distributor exists. Some are never used.
  await db.delete(policies).where(sql`
    ${policies.createdAt} < now() - interval '7 days'
    and ${policies.hash} not in (select ${distributors.policyHash} from ${distributors})
    and ${policies.hash} not in (
      select ${distributors.pendingPolicy} ->> 'policyHash' from ${distributors} where ${distributors.pendingPolicy} is not null
    )
    and ${policies.hash} not in (select ${epochs.policyHash} from ${epochs})`);
  await db.delete(opsRuns).where(sql`${opsRuns.startedAt} < now() - interval '90 days'`);
  const store = createTransferStore(db);
  for (const token of await followedTokens(db)) {
    await store.prune(token, await neededFrom(db, client, token, safe));
  }
}
