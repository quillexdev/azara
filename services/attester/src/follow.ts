// Follows the chain through the attester's own RPC: which distributors exist, and the
// transfers of the tokens that their policies name. Nothing here comes from the indexer.
import type { TransferStore } from "@azara/chain/balances";
import { blockTime } from "@azara/chain/blocks";
import type { BlockTime } from "@azara/chain/blocks";
import { weighAmount } from "@azara/chain/config";
import type { ChainConfig } from "@azara/chain/config";
import type { DistributorState } from "@azara/chain/distributor";
import { creationBlock } from "@azara/chain/explorer";
import type { Explorer } from "@azara/chain/explorer";
import { readLogs } from "@azara/chain/logs";
import { makeRoom, shareRoom, storeLimits, syncTransfers, TokenTooLarge } from "@azara/chain/transfers";
import type { createKeeper } from "@azara/chain/transfers";
import { takeTurns } from "@azara/chain/turns";
import type { Candidate } from "@azara/chain/turns";
import { tokenStream } from "@azara/db";
import type { Db } from "@azara/db";
import { chainCursors, knownDistributors } from "@azara/db/schema";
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
/** The indexer finds the first transfer of a token within minutes, because its RPC answers long ranges. */
const HINT_WITHIN_MS = 10 * 60_000;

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
  db: Db;
  client: PublicClient;
  config: ChainConfig;
  store: TransferStore;
  explorer: Explorer | null;
  keepFrom: ReturnType<typeof createKeeper>;
  /** Reads a policy and checks it against its hash. */
  policyOf: (hash: Hex) => Promise<Policy | null>;
  /** Tokens that take too much space, and until when they are left alone. */
  givenUp: Map<Address, number>;
  /** Tokens to read from the first block of the chain on. See `Attester`. */
  doubted: Set<Address>;
  /** Since when a token waits for Azara's indexer to find its first transfer. */
  waiting: Map<Address, number>;
  /** Counts the rounds, so that tokens can take turns. */
  round: number;
  watch: Watch;
  log: Logger;
};

type Need = {
  /** When the oldest period begins that somebody may still ask about. */
  since: bigint;
  /** The money that waits for its holders, as parts of the limits per epoch. */
  money: bigint;
};

/** The tokens that the policies of these distributors name. */
async function neededTokens({ config, policyOf }: FollowContext, states: readonly DistributorState[]): Promise<Map<Address, Need>> {
  const needed = new Map<Address, Need>();
  for (const state of states) {
    const { asset, available, last, policyHash, pendingPolicy } = state;
    const since = oldestPeriod(state);
    const money = weighAmount(config, asset, available + (last?.status === "Proposed" ? last.total : 0n));
    for (const hash of new Set([policyHash, pendingPolicy?.policyHash])) {
      const policy = hash === undefined ? null : await policyOf(hash);
      if (policy?.mode !== "holders-twab") continue;
      const known = needed.get(policy.token) ?? { since, money: 0n };
      needed.set(policy.token, { since: since < known.since ? since : known.since, money: known.money + money });
    }
  }
  return needed;
}

const moneyOf = (needed: ReadonlyMap<Address, Need>) => () =>
  Promise.resolve(new Map([...needed].map(([token, { money }]) => [token, money] as const)));

/** Reads the transfers of every token that the policies of these distributors name. */
export async function syncTokens(
  context: FollowContext,
  states: readonly DistributorState[],
  safe: BlockTime,
  signal: AbortSignal,
): Promise<void> {
  const { client, config, store, keepFrom, givenUp, watch, log } = context;
  const needed = await neededTokens(context, states);
  const candidates: Candidate[] = [];
  for (const [token, { money }] of needed) {
    if ((givenUp.get(token) ?? 0) <= Date.now()) candidates.push({ token, next: await store.nextBlock(token), weight: money });
  }
  for (const token of takeTurns(candidates, safe.number, context.round++)) {
    signal.throwIfAborted();
    const turn = AbortSignal.timeout(TURN_MS);
    try {
      await syncTransfers(client, store, token, {
        toBlock: safe.number,
        creationBlock: () => findStart(context, token, safe),
        neededFrom: () => keepFrom(needed.get(token)?.since ?? 0n, safe),
        moneyBehind: moneyOf(needed),
        limits: storeLimits(config),
        signal: AbortSignal.any([signal, turn]),
      });
      watch.worked(token);
    } catch (error) {
      if (signal.aborted) throw error;
      if (turn.aborted) continue;
      log.warn({ err: error, token }, "could not read the transfers of a token");
      watch.failed(token, `the transfers of ${token} could not be read for minutes`, { reason: String(error) });
      await giveUpOn(context, error);
    }
  }
}

/** Leaves the token alone for a day that took too much space. */
async function giveUpOn({ givenUp, store }: FollowContext, error: unknown): Promise<void> {
  if (!(error instanceof TokenTooLarge)) return;
  givenUp.set(error.token, Date.now() + GIVE_UP_FOR_MS);
  await store.forget(error.token);
}

/**
 * Where to start with a token. The explorer of mainnet turns servers away, and the attester's
 * RPC needs hours for the whole chain, so Azara's indexer may say where the first transfer is.
 * If that is wrong, the balances don't add up to the total supply, and the epoch is not
 * confirmed. The second look then believes nobody.
 */
async function findStart(context: FollowContext, token: Address, safe: BlockTime): Promise<bigint | null> {
  const { client, explorer, doubted, waiting } = context;
  if (doubted.delete(token)) return 0n;
  const created = await creationBlock(client, token, explorer, { patient: true });
  if (created > 0n) return created;
  const hint = await firstTransfer(context, token, safe);
  if (hint !== null) return hint;
  const since = waiting.get(token) ?? Date.now();
  waiting.set(token, since);
  return Date.now() - since < HINT_WITHIN_MS ? null : 0n;
}

/** The first block that can hold a transfer, according to the indexer. Null while it is still looking. */
async function firstTransfer({ db }: FollowContext, token: Address, safe: BlockTime): Promise<bigint | null> {
  const { rows } = await db.execute<{ first: string | null; next: string }>(sql`
    select first_transfer::text as first, next_block::text as next from public.chain_cursors where stream = ${tokenStream(token)}`);
  const [row] = rows;
  if (row === undefined) return null;
  if (row.first !== null) return BigInt(row.first);
  return BigInt(row.next) + READ_AGAIN >= safe.number ? BigInt(row.next) : null; // there has been none so far
}

/** Deletes the transfers of tokens that no policy has named for a week, and shares the space among the others. */
export async function tidyUp(context: FollowContext, states: readonly DistributorState[], safe: BlockTime): Promise<void> {
  const { db, config, store, keepFrom, log } = context;
  const [needed, limits] = [await neededTokens(context, states), storeLimits(config)];
  const unused = await db
    .select({ stream: chainCursors.stream })
    .from(chainCursors)
    .where(and(like(chainCursors.stream, tokenStream("0x%")), lt(chainCursors.updatedAt, sql`now() - interval '7 days'`)));
  for (const { stream } of unused) {
    const token = stream.slice(tokenStream("0x").length - 2) as Address;
    if (!needed.has(token)) await store.forget(token);
  }
  const attempt = async (work: Promise<void>) => {
    try {
      await work;
    } catch (error) {
      log.warn({ err: error }, "could not make room");
      await giveUpOn(context, error);
    }
  };
  for (const [token, { since }] of needed) await attempt(makeRoom(store, token, () => keepFrom(since, safe), limits));
  await attempt(shareRoom(store, limits, moneyOf(needed)));
}
