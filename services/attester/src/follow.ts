// Follows the chain through the attester's own RPC: which distributors exist, and the
// transfers of the tokens that their policies name. Nothing here comes from the indexer.
import type { TransferStore } from "@azara/chain/balances";
import { blockTime } from "@azara/chain/blocks";
import type { BlockTime } from "@azara/chain/blocks";
import type { DistributorState } from "@azara/chain/distributor";
import { creationBlock } from "@azara/chain/explorer";
import type { Explorer } from "@azara/chain/explorer";
import { readLogs } from "@azara/chain/logs";
import { syncTransfers } from "@azara/chain/transfers";
import type { createKeeper } from "@azara/chain/transfers";
import { tokenStream } from "@azara/db";
import type { Db } from "@azara/db";
import { chainCursors, knownDistributors } from "@azara/db/schema";
import { AzaraError } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { factoryAbi } from "@azara/protocol/abi";
import type { Logger, Watch } from "@azara/shared";
import { and, eq, like, lt, sql } from "drizzle-orm";
import { decodeEventLog, encodeEventTopics } from "viem";
import type { PublicClient } from "viem";

/** The newest blocks are read several times, in case an RPC was a little behind. */
const READ_AGAIN = 1_000n;
/** How long one token may keep the others waiting. The next round goes on from where it stopped. */
const TURN_MS = 30_000;
const GIVE_UP_FOR_MS = 24 * 3_600_000;

const lower = (address: string) => address.toLowerCase() as Address;
const streamOf = (factory: Address) => `factory:${factory}`;
const CREATED = encodeEventTopics({ abi: factoryAbi, eventName: "DistributorCreated" }) as Hex[];

/** Remembers a block before the factory existed, so that no search is needed later. */
export async function noteStart(db: Db, client: PublicClient, factory: Address): Promise<void> {
  const { number } = await blockTime(client, "latest");
  await db.insert(chainCursors).values({ stream: streamOf(factory), startBlock: number, nextBlock: number }).onConflictDoNothing();
}

/** Stores every distributor that the factory has created since the last call. */
export async function syncDistributors(
  { db, client, explorer }: { db: Db; client: PublicClient; explorer: Explorer | null },
  factory: Address,
  signal: AbortSignal,
): Promise<void> {
  const stream = streamOf(factory);
  const [cursor] = await db.select().from(chainCursors).where(eq(chainCursors.stream, stream));
  let next = cursor?.nextBlock;
  if (next === undefined) {
    next = await creationBlock(client, factory, explorer, { patient: true });
    await db.insert(chainCursors).values({ stream, startBlock: next, nextBlock: next });
  }
  const latest = await client.getBlockNumber();
  if (latest < next) return;
  await readLogs(client, { address: factory, topics: CREATED, fromBlock: next, toBlock: latest, signal }, async (logs, upTo) => {
    const rows = logs.map(({ topics, data, blockNumber }) => {
      const { args } = decodeEventLog({ abi: factoryAbi, eventName: "DistributorCreated", topics: topics as [Hex, ...Hex[]], data });
      return { address: lower(args.distributor), asset: lower(args.asset), createdBlock: blockNumber };
    });
    await db.transaction(async (tx) => {
      if (rows.length > 0) await tx.insert(knownDistributors).values(rows).onConflictDoNothing();
      const seen = upTo + 1n < latest - READ_AGAIN ? upTo + 1n : latest - READ_AGAIN;
      await tx
        .update(chainCursors)
        .set({ nextBlock: sql`greatest(${chainCursors.nextBlock}, ${seen}::bigint)`, updatedAt: sql`now()` })
        .where(eq(chainCursors.stream, stream));
    });
  });
}

/** When the oldest period begins that a distributor may still ask about. */
function oldestPeriod({ last, nextPeriodStart }: DistributorState): bigint {
  const isOpen = last !== null && ["Proposed", "Review", "Open"].includes(last.status);
  return isOpen && last.periodStart < nextPeriodStart ? last.periodStart : nextPeriodStart;
}

export type FollowContext = {
  client: PublicClient;
  store: TransferStore;
  explorer: Explorer | null;
  keepFrom: ReturnType<typeof createKeeper>;
  /** Reads a policy and checks it against its hash. */
  policyOf: (hash: Hex) => Promise<Policy | null>;
  /** Tokens with too many holders, and until when they are left alone. */
  givenUp: Map<Address, number>;
  watch: Watch;
  log: Logger;
};

/** Reads the transfers of every token that the policies of these distributors name. */
export async function syncTokens(
  context: FollowContext,
  states: readonly DistributorState[],
  safe: BlockTime,
  signal: AbortSignal,
): Promise<void> {
  const { client, store, explorer, keepFrom, policyOf, givenUp, watch, log } = context;
  const needed = new Map<Address, bigint>();
  for (const state of states) {
    for (const hash of new Set([state.policyHash, state.pendingPolicy?.policyHash])) {
      const policy = hash === undefined ? null : await policyOf(hash);
      if (policy?.mode !== "holders-twab") continue;
      const since = oldestPeriod(state);
      const known = needed.get(policy.token);
      needed.set(policy.token, known === undefined || since < known ? since : known);
    }
  }
  for (const [token, since] of needed) {
    signal.throwIfAborted();
    if ((givenUp.get(token) ?? 0) > Date.now()) continue;
    const turn = AbortSignal.timeout(TURN_MS);
    try {
      await syncTransfers(client, store, token, {
        toBlock: safe.number,
        creationBlock: () => creationBlock(client, token, explorer, { patient: true }),
        neededFrom: () => keepFrom(since, safe),
        signal: AbortSignal.any([signal, turn]),
      });
      watch.worked(token);
    } catch (error) {
      if (signal.aborted) throw error;
      if (turn.aborted) continue;
      log.warn({ err: error, token }, "could not read the transfers of a token");
      watch.failed(token, `the transfers of ${token} could not be read for minutes`, { reason: String(error) });
      if (!(error instanceof AzaraError) || error.code !== "CAPACITY_EXCEEDED") continue;
      givenUp.set(token, Date.now() + GIVE_UP_FOR_MS);
      await store.forget(token);
    }
  }
}

/** Deletes the transfers of tokens that no policy has named for a week. */
export async function forgetUnused(db: Db, store: TransferStore): Promise<void> {
  const unused = await db
    .select({ stream: chainCursors.stream })
    .from(chainCursors)
    .where(and(like(chainCursors.stream, tokenStream("0x%")), lt(chainCursors.updatedAt, sql`now() - interval '7 days'`)));
  for (const { stream } of unused) await store.forget(stream.slice(tokenStream("0x").length - 2) as Address);
}
