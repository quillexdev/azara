// Deletes what nobody can ask for any more.
import type { BlockTime } from "@azara/chain/blocks";
import { makeRoom, readLostAgain, shareRoom, storeLimits } from "@azara/chain/transfers";
import { tokenStream } from "@azara/db";
import { chainCursors, distributors, epochs, opsRuns, policies } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import { like, sql } from "drizzle-orm";
import { followedTokens, giveUpOn, neededFrom, readPayers } from "../token.ts";
import type { TokenContext } from "../token.ts";

export async function prune(context: TokenContext, safe: BlockTime, signal: AbortSignal): Promise<void> {
  const { db, config, store, finder, readAgain, log } = context;
  // A policy is stored before its distributor exists. Some are never used.
  await db.delete(policies).where(sql`
    ${policies.createdAt} < now() - interval '7 days'
    and ${policies.hash} not in (select ${distributors.policyHash} from ${distributors})
    and ${policies.hash} not in (
      select ${distributors.pendingPolicy} ->> 'policyHash' from ${distributors} where ${distributors.pendingPolicy} is not null
    )
    and ${policies.hash} not in (select ${epochs.policyHash} from ${epochs})`);
  await db.delete(opsRuns).where(sql`${opsRuns.startedAt} < now() - interval '90 days'`);
  const followed = await followedTokens(context);
  const streams = await db
    .select({ stream: chainCursors.stream })
    .from(chainCursors)
    .where(like(chainCursors.stream, tokenStream("0x%")));
  for (const { stream } of streams) {
    const token = stream.slice(tokenStream("0x").length - 2) as Address;
    if (!followed.includes(token)) await store.forget(token);
  }
  const limits = storeLimits(config);
  const attempt = async (work: Promise<void>) => {
    try {
      await work;
    } catch (error) {
      log.warn({ err: error }, "could not make room");
      await giveUpOn(context, error);
    }
  };
  for (const token of followed) {
    signal.throwIfAborted();
    await attempt(makeRoom(store, token, () => neededFrom(context, token, safe), limits));
  }
  await attempt(shareRoom(store, limits, () => readPayers(context, safe)));
  const lost = await readLostAgain(store, finder, await readPayers(context, safe), safe, readAgain, limits);
  if (lost !== null) log.warn({ token: lost }, "reading a token again, because a period needs transfers that were summed up");
}
