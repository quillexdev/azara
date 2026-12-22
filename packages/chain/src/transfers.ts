// Keeps a copy of every transfer of a token. The indexer and the attester both do this,
// each from its own RPC into its own tables.
import { AzaraError } from "@azara/protocol";
import type { Address, Transfer } from "@azara/protocol";
import type { PublicClient } from "viem";
import type { TransferStore } from "./balances.ts";
import type { BlockFinder, BlockTime } from "./blocks.ts";
import type { ChainConfig } from "./config.ts";
import { parseTransfer, readLogs, transferTopics } from "./logs.ts";

/** How many seconds back a new distributor may start. START_RANGE in AzaraFactory.sol. */
export const START_RANGE = 31n * 86_400n;
const HOUR = 3_600n;

/** How many new transfers arrive between two looks at the space that all of them take. */
const CHECK_EVERY = 100_000;

export type StoreLimits = {
  /** Summing up fewer transfers than this would not save much space. */
  worthIt: number;
  /** A token with more transfers than this keeps only the newest ones. */
  perToken: number;
  keptPerToken: number;
  /** With more holders than this, a ledger would be larger than docs/02 section 7 allows. */
  accounts: number;
  /** The most transfers and accounts of all tokens together. A row takes about 300 bytes. */
  inTotal: number;
};

/** What a token keeps still holds two full epochs. Most holders of a token are too small to be paid. */
export function storeLimits({ maxTransfers, maxRecipients }: Pick<ChainConfig, "maxTransfers" | "maxRecipients">): StoreLimits {
  const accounts = 10 * maxRecipients;
  return { worthIt: 20_000, perToken: 3 * maxTransfers, keptPerToken: 2 * maxTransfers, accounts, inTotal: 3 * Math.max(2 * maxTransfers, accounts) };
}

/** A token takes more space than it may, so it can't be followed for now. */
export class TokenTooLarge extends AzaraError {
  readonly token: Address;
  constructor(token: Address, reason: string) {
    super("CAPACITY_EXCEEDED", `${token} ${reason}`);
    this.token = token;
  }
}

/**
 * Returns a function that finds a block from which on everything has to be kept, so that
 * periods from `since` on can be computed. A new distributor can start in the past, so the
 * range that the factory allows is kept as well.
 */
export function createKeeper(finder: BlockFinder): (since: bigint, safe: BlockTime) => Promise<bigint> {
  return async (since, safe) => {
    finder.settle(safe);
    const oldest = safe.timestamp - START_RANGE;
    const time = since < oldest ? since : oldest;
    // A block that is a little earlier will do. That way many tokens share one search.
    return await finder.firstAtOrAfter(time - (time % HOUR), { within: HOUR });
  };
}

/** How much money waits for the holders of each token, in parts that can be compared. */
export type MoneyBehind = () => Promise<ReadonlyMap<Address, bigint>>;

export type SyncOptions = {
  /** The last block to read. It has to be a safe one, because nothing is read twice. */
  toBlock: bigint;
  /** Where to start with a token that is new. Null when that is not known yet. */
  creationBlock: () => Promise<bigint | null>;
  /** The first block that a period may still ask about. */
  neededFrom: () => Promise<bigint>;
  moneyBehind: MoneyBehind;
  limits: StoreLimits;
  signal?: AbortSignal;
  checkEvery?: number;
};

/** New transfers since the last look at how much is stored. */
const unchecked = new WeakMap<TransferStore, number>();

/** Reads on from where the last call stopped. Throws TokenTooLarge when a token, not always this one, has to go. */
export async function syncTransfers(client: PublicClient, store: TransferStore, token: Address, options: SyncOptions): Promise<void> {
  const { toBlock, signal, neededFrom, moneyBehind, limits, checkEvery = CHECK_EVERY } = options;
  let next = await store.nextBlock(token);
  if (next === null) {
    next = await options.creationBlock();
    if (next === null) return;
    await store.start(token, next);
  }
  const query = { address: token, topics: transferTopics(), fromBlock: next, toBlock, ...(signal === undefined ? {} : { signal }) };
  await readLogs(client, query, async (logs, upTo) => {
    const transfers = logs.map(parseTransfer).filter((transfer): transfer is Transfer => transfer !== null);
    await store.append(token, transfers, upTo + 1n);
    const count = (unchecked.get(store) ?? 0) + transfers.length;
    unchecked.set(store, count < checkEvery ? count : 0);
    if (count < checkEvery) return;
    await makeRoom(store, token, neededFrom, limits);
    await shareRoom(store, limits, moneyBehind);
  });
}

/**
 * Sums up the transfers that no epoch can ask about any more. A token with too many loses some
 * that one could ask about: an epoch that begins there would be too large anyway.
 */
export async function makeRoom(store: TransferStore, token: Address, neededFrom: () => Promise<bigint>, limits: StoreLimits): Promise<void> {
  const [own, next] = [await store.count(token), await store.nextBlock(token)];
  if (next === null || own < limits.worthIt) return;
  let block = await neededFrom();
  if (block > next) block = next;
  if (own > limits.perToken) {
    const cut = await store.startOfNewest(token, limits.keptPerToken);
    if (cut > block) block = cut;
  } else if ((await store.count(token, block)) < limits.worthIt) {
    return;
  }
  const accounts = await store.sumUp(token, block);
  if (accounts > limits.accounts) throw new TokenTooLarge(token, `has ${accounts} holders, the limit is ${limits.accounts}`);
}

/**
 * While all tokens together take too much space, one of them gives up half of its transfers:
 * the one with the most rows for the money that depends on it. Anybody can name busy tokens in
 * the rules of a distributor, and that must not push out those that somebody is paid for.
 */
export async function shareRoom(store: TransferStore, { inTotal }: Pick<StoreLimits, "inTotal">, moneyBehind: MoneyBehind): Promise<void> {
  let money: ReadonlyMap<Address, bigint> | null = null;
  for (;;) {
    const sizes = (await store.sizes()).map((size) => ({ ...size, rows: size.transfers + size.accounts }));
    if (sizes.reduce((sum, { rows }) => sum + rows, 0) <= inTotal) return;
    const behind = (money ??= await moneyBehind());
    const share = ({ token, rows }: { token: Address; rows: number }) => (BigInt(rows) * 1_000_000n) / ((behind.get(token) ?? 0n) + 1n);
    const [first] = sizes.sort((a, b) => (share(a) > share(b) ? -1 : share(a) < share(b) ? 1 : 0));
    if (first === undefined) return;
    if (first.accounts >= first.transfers) throw new TokenTooLarge(first.token, "takes more space than there is for it");
    await store.sumUp(first.token, await store.startOfNewest(first.token, Math.floor(first.transfers / 2)));
  }
}
