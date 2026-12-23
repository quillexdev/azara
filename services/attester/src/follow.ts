// Follows the chain through the attester's own RPC: which distributors exist, and the
// transfers of the tokens that their policies name. Nothing here comes from the indexer.
import type { TransferStore } from "@azara/chain/balances";
import { blockTime } from "@azara/chain/blocks";
import type { BlockFinder, BlockTime } from "@azara/chain/blocks";
import { weighAmount } from "@azara/chain/config";
import type { ChainConfig } from "@azara/chain/config";
import type { DistributorState } from "@azara/chain/distributor";
import { creationBlock } from "@azara/chain/explorer";
import type { Explorer } from "@azara/chain/explorer";
import { readLogs } from "@azara/chain/logs";
import { isRecent, makeRoom, readLostAgain, shareRoom, storeLimits, syncInTurns, TokenTooLarge } from "@azara/chain/transfers";
import type { createKeeper, Payer } from "@azara/chain/transfers";
import type { TokenRounds } from "@azara/chain/turns";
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
const GIVE_UP_FOR_MS = 24 * 3_600_000;
/** The indexer finds the first transfer of a token within minutes, because its RPC answers long ranges. */
const HINT_WITHIN_MS = 10 * 60_000;
/** One takes 200 bytes. With more than this, every round reads all of them again. */
const REMEMBERED_POLICIES = 10_000;

const lower = (address: string) => address.toLowerCase() as Address;
const FACTORY = "factory:";
const streamOf = (factory: Address) => `${FACTORY}${factory}`;
const CREATED = encodeEventTopics({ abi: factoryAbi, eventName: "DistributorCreated" }) as Hex[];

/** Remembers a block before the factory existed, so that no search is needed later. */
export async function noteStart(db: Db, client: PublicClient, factory: Address): Promise<void> {
  const { number } = await blockTime(client, "latest");
  await db.insert(chainCursors).values({ stream: streamOf(factory), startBlock: number, nextBlock: number }).onConflictDoNothing();
}

/**
 * Stores every distributor that was created since the last call. Nobody can keep a factory that was
 * replaced from creating more, so every one that this database knows is followed for good.
 */
export async function syncDistributors(
  { db, client, explorer }: { db: Db; client: PublicClient; explorer: Explorer | null },
  { factory: newest, olderFactories }: Pick<ChainConfig, "factory" | "olderFactories">,
  signal: AbortSignal,
): Promise<void> {
  const cursors = await db.select().from(chainCursors).where(like(chainCursors.stream, `${FACTORY}%`));
  const known = cursors.map(({ stream, nextBlock }) => ({ factory: stream.slice(FACTORY.length) as Address, nextBlock }));
  for (const added of [newest, ...olderFactories]) {
    if (known.some(({ factory }) => factory === added)) continue;
    const nextBlock = await creationBlock(client, added, explorer, { patient: true });
    await db.insert(chainCursors).values({ stream: streamOf(added), startBlock: nextBlock, nextBlock });
    known.push({ factory: added, nextBlock });
  }
  const latest = await client.getBlockNumber();
  for (const { factory, nextBlock } of known) {
    if (latest >= nextBlock) await readCreated({ db, client }, factory, { from: nextBlock, latest }, signal);
  }
}

async function readCreated(
  { db, client }: { db: Db; client: PublicClient }, factory: Address, { from, latest }: { from: bigint; latest: bigint }, signal: AbortSignal,
): Promise<void> {
  await readLogs(client, { address: factory, topics: CREATED, fromBlock: from, toBlock: latest, signal }, async (logs, upTo) => {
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
        .where(eq(chainCursors.stream, streamOf(factory)));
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
  finder: BlockFinder;
  explorer: Explorer | null;
  keepFrom: ReturnType<typeof createKeeper>;
  /** The token whose holders a policy pays. Null for fixed shares, and for rules that nobody has published. */
  tokenOf: (hash: Hex) => Promise<Address | null>;
  /** Tokens that take too much space, and until when they are left alone. */
  givenUp: Map<Address, number>;
  /** Since when a token waits for Azara's indexer to find its first transfer. */
  waiting: Map<Address, number>;
  /** When a token was read again because a distributor with money had lost its start. See `readLostAgain`. */
  readAgain: Map<Address, number>;
  rounds: TokenRounds;
  watch: Watch;
  log: Logger;
};

/**
 * Returns a function that finds the token of a policy. Every round asks for those of all distributors again,
 * so it remembers them. Anybody can cause more of them, and a policy can have 64 KB. So it keeps only the
 * tokens, and only of the policies that were asked for last.
 */
export function rememberTokens(read: (hash: Hex) => Promise<Policy | null>): FollowContext["tokenOf"] {
  const known = new Map<Hex, Address | null>();
  return async (hash) => {
    let token = known.get(hash);
    if (token === undefined) {
      const policy = await read(hash);
      if (policy === null) return null; // somebody may still publish it
      token = policy.mode === "holders-twab" ? policy.token : null;
    }
    known.delete(hash);
    known.set(hash, token);
    if (known.size > REMEMBERED_POLICIES) {
      const [oldest] = known.keys();
      if (oldest !== undefined) known.delete(oldest);
    }
    return token;
  };
}

/** `waiting` is the part of the money that has not been confirmed for anybody yet. */
type Need = Payer & { waiting: bigint };

/** The tokens that the policies of these distributors name, with what each of them needs. */
async function neededTokens(
  { config, tokenOf }: FollowContext, states: readonly DistributorState[], now: bigint,
): Promise<Map<Address, Need[]>> {
  const needed = new Map<Address, Need[]>();
  for (const state of states) {
    const { asset, available, last, policyHash, pendingPolicy } = state;
    const paid = last !== null && last.status !== "Cancelled" && isRecent(last.proposedAt, now) ? last.total : 0n;
    const need: Need = {
      since: oldestPeriod(state),
      money: weighAmount(config, asset, available + paid),
      waiting: weighAmount(config, asset, available + (last?.status === "Proposed" ? last.total : 0n)),
    };
    const named = new Set<Address>();
    for (const hash of [policyHash, pendingPolicy?.policyHash]) {
      const token = hash === undefined ? null : await tokenOf(hash);
      if (token !== null) named.add(token);
    }
    for (const token of named) needed.set(token, [...(needed.get(token) ?? []), need]);
  }
  return needed;
}

const oldestOf = (needs: readonly Need[], safe: BlockTime): bigint =>
  needs.reduce((oldest, { since }) => (since < oldest ? since : oldest), safe.timestamp);

/** Reads the transfers of every token that the policies of these distributors name. */
export async function syncTokens(
  context: FollowContext,
  states: readonly DistributorState[],
  safe: BlockTime,
  signal: AbortSignal,
): Promise<void> {
  const { client, config, store, keepFrom, givenUp, rounds, watch, log } = context;
  const needed = await neededTokens(context, states, safe.timestamp);
  const followed = [...needed.keys()].filter((token) => (givenUp.get(token) ?? 0) <= Date.now());
  const next = await store.nextBlocks(followed);
  const candidates = followed.map((token) => ({
    token, next: next.get(token) ?? null, money: (needed.get(token) ?? []).reduce((sum, { waiting }) => sum + waiting, 0n),
  }));
  await syncInTurns(client, store, candidates, rounds, {
    toBlock: safe.number,
    creationBlock: (token) => findStart(context, token, safe),
    neededFrom: (token) => keepFrom(oldestOf(needed.get(token) ?? [], safe), safe),
    payers: () => Promise.resolve(needed),
    limits: storeLimits(config),
    signal,
    report: async (token, error) => {
      if (error === null) {
        watch.worked(token);
        return;
      }
      log.warn({ err: error, token }, "could not read the transfers of a token");
      watch.failed(token, `the transfers of ${token} could not be read for minutes`, { reason: String(error) });
      await giveUpOn(context, error);
    },
  });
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
 * confirmed. The second look then believes nobody, see `startOver`.
 */
async function findStart(context: FollowContext, token: Address, safe: BlockTime): Promise<bigint | null> {
  const { client, explorer, waiting } = context;
  const created = await creationBlock(client, token, explorer, { patient: true });
  const start = created > 0n ? created : await firstTransfer(context, token, safe);
  const since = waiting.get(token) ?? Date.now();
  if (start === null && Date.now() - since < HINT_WITHIN_MS) {
    waiting.set(token, since);
    return null;
  }
  waiting.delete(token); // it can be forgotten and needed again, and then it waits anew
  return start ?? 0n;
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
  const { db, config, store, finder, keepFrom, waiting, readAgain, log } = context;
  const [needed, limits] = [await neededTokens(context, states, safe.timestamp), storeLimits(config)];
  const unused = await db
    .select({ stream: chainCursors.stream })
    .from(chainCursors)
    .where(and(like(chainCursors.stream, tokenStream("0x%")), lt(chainCursors.updatedAt, sql`now() - interval '7 days'`)));
  for (const { stream } of unused) {
    const token = stream.slice(tokenStream("0x").length - 2) as Address;
    if (!needed.has(token)) await store.forget(token);
  }
  for (const token of waiting.keys()) if (!needed.has(token)) waiting.delete(token);
  const attempt = async (work: Promise<void>) => {
    try {
      await work;
    } catch (error) {
      log.warn({ err: error }, "could not make room");
      await giveUpOn(context, error);
    }
  };
  for (const [token, needs] of needed) await attempt(makeRoom(store, token, () => keepFrom(oldestOf(needs, safe), safe), limits));
  await attempt(shareRoom(store, limits, () => Promise.resolve(needed)));
  const lost = await readLostAgain(store, finder, needed, safe, readAgain, limits);
  if (lost !== null) log.warn({ token: lost }, "reading a token again, because a period needs transfers that were summed up");
}
