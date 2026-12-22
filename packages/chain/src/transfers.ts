// Keeps a copy of every transfer of a token. The indexer and the attester both do this,
// each from its own RPC into its own tables.
import { AzaraError } from "@azara/protocol";
import type { Address, Transfer } from "@azara/protocol";
import type { PublicClient } from "viem";
import type { TransferStore } from "./balances.ts";
import { firstBlockAtOrAfter } from "./blocks.ts";
import type { BlockTime } from "./blocks.ts";
import { parseTransfer, readLogs, transferTopics } from "./logs.ts";

/** The most transfers that one epoch may contain. See docs/02 section 7. */
export const MAX_TRANSFERS = 500_000;
/** With more holders than this, a ledger would be larger than docs/02 section 7 allows. */
export const MAX_ACCOUNTS = 1_000_000;

/** How many seconds back a new distributor may start. START_RANGE in AzaraFactory.sol. */
export const START_RANGE = 31n * 86_400n;
const HOUR = 3_600n;

/** Summing up fewer transfers than this would not save much space. */
const WORTH_SUMMING_UP = 20_000;
/** How many new transfers of a token arrive between two looks at the space it takes. */
const CHECK_EVERY = 100_000;
/** A token with more stored transfers than this keeps only the newest ones, and those still hold two full epochs. */
const MOST_PER_TOKEN = 3 * MAX_TRANSFERS;
const KEPT_PER_TOKEN = 2 * MAX_TRANSFERS;
/** When all tokens together have more than this, the largest one keeps only half of its own. */
const MOST_IN_TOTAL = 8 * MAX_TRANSFERS;

/**
 * Returns a function that finds a block from which on everything has to be kept, so that
 * periods from `since` on can be computed. A new distributor can start in the past, so the
 * range that the factory allows is kept as well.
 */
export function createKeeper(client: PublicClient): (since: bigint, safe: BlockTime) => Promise<bigint> {
  const blocks = new Map<bigint, bigint>();
  return async (since, safe) => {
    const oldest = safe.timestamp - START_RANGE;
    const time = since < oldest ? since : oldest;
    // A block that is a little earlier will do. That way many tokens share one search.
    const hour = time - (time % HOUR);
    const block = blocks.get(hour) ?? (await firstBlockAtOrAfter(client, hour, { within: HOUR }));
    if (blocks.size > 1_000) blocks.clear();
    blocks.set(hour, block);
    return block;
  };
}

export type SyncOptions = {
  /** The last block to read. It has to be a safe one, because nothing is read twice. */
  toBlock: bigint;
  /** Where to start with a token that is new. */
  creationBlock: () => Promise<bigint>;
  /** The first block that a period may still ask about. */
  neededFrom: () => Promise<bigint>;
  signal?: AbortSignal;
  checkEvery?: number;
};

/** New transfers since the last look at how much is stored. */
const unchecked = new WeakMap<TransferStore, Map<Address, number>>();

/** Reads on from where the last call stopped. Throws CAPACITY_EXCEEDED for a token with too many holders. */
export async function syncTransfers(
  client: PublicClient,
  store: TransferStore,
  token: Address,
  options: SyncOptions,
): Promise<void> {
  const { toBlock, signal, neededFrom, checkEvery = CHECK_EVERY } = options;
  let next = await store.nextBlock(token);
  if (next === null) {
    next = await options.creationBlock();
    await store.start(token, next);
  }
  const counts = unchecked.get(store) ?? new Map<Address, number>();
  unchecked.set(store, counts);
  const query = { address: token, topics: transferTopics(), fromBlock: next, toBlock, ...(signal === undefined ? {} : { signal }) };
  await readLogs(client, query, async (logs, upTo) => {
    const transfers = logs.map(parseTransfer).filter((transfer): transfer is Transfer => transfer !== null);
    await store.append(token, transfers, upTo + 1n);
    const count = (counts.get(token) ?? 0) + transfers.length;
    counts.set(token, count < checkEvery ? count : 0);
    if (count >= checkEvery) await makeRoom(store, token, neededFrom);
  });
}

type Limits = { worthIt: number; perToken: number; keptPerToken: number; inTotal: number; accounts: number };
const LIMITS: Limits = {
  worthIt: WORTH_SUMMING_UP, perToken: MOST_PER_TOKEN, keptPerToken: KEPT_PER_TOKEN, inTotal: MOST_IN_TOTAL, accounts: MAX_ACCOUNTS,
};

/**
 * Sums up the transfers that no epoch can ask about any more. A token that takes too much
 * space loses some that one could: a window that begins there holds too many for an epoch
 * anyway. Throws CAPACITY_EXCEEDED for a token with too many holders.
 */
export async function makeRoom(
  store: TransferStore,
  token: Address,
  neededFrom: () => Promise<bigint>,
  limits: Partial<Limits> = {},
): Promise<void> {
  const { worthIt, perToken, keptPerToken, inTotal, accounts } = { ...LIMITS, ...limits };
  const [own, next] = [await store.count(token), await store.nextBlock(token)];
  if (next === null || own < worthIt) return;
  let kept = Infinity;
  if (own > perToken) kept = keptPerToken;
  // Busy tokens that somebody names on purpose must not push out a quiet one.
  else if (own > perToken / 10 && (await store.count()) > inTotal && (await store.largest()) === token) kept = Math.floor(own / 2);

  let block = await neededFrom();
  if (block > next) block = next;
  if (own > kept) {
    const cut = await store.startOfNewest(token, kept);
    if (cut > block) block = cut;
  } else if ((await store.count(token, block)) < worthIt) {
    return;
  }
  const holders = await store.sumUp(token, block);
  if (holders > accounts) throw new AzaraError("CAPACITY_EXCEEDED", `${token} has ${holders} holders, the limit is ${accounts}`);
}
