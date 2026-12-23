// Keeps a copy of every transfer of a token. The indexer and the attester both do this,
// each from its own RPC into its own tables.
import { AzaraError } from "@azara/protocol";
import type { Address, Transfer } from "@azara/protocol";
import type { PublicClient } from "viem";
import type { TransferStore } from "./balances.ts";
import type { BlockFinder, BlockTime } from "./blocks.ts";
import type { ChainConfig } from "./config.ts";
import { parseTransfer, readLogs, transferTopics } from "./logs.ts";
import { takeTurns } from "./turns.ts";
import type { Candidate, TokenRounds } from "./turns.ts";

/** How many seconds back a new distributor may start. START_RANGE in AzaraFactory.sol. */
export const START_RANGE = 31n * 86_400n;
/** What a distributor has paid out within so many seconds shows what it will pay again. */
const RECENT = 2n * START_RANGE;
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

/** A distributor that pays the holders of a token. */
export type Payer = {
  /** When the oldest period begins that it may still ask about. */
  since: bigint;
  /** What it could pay out now, together with what it paid last, in parts that can be compared. */
  money: bigint;
};
/** The distributors behind each token. */
export type Payers = ReadonlyMap<Address, readonly Payer[]>;

/** Whether the last payout of a distributor still counts as money behind its token. Between two payments it often has nothing else. */
export const isRecent = (paidAt: bigint, now: bigint): boolean => paidAt > now - RECENT;

/** All the money behind a token. */
export const moneyBehind = (payers: Payers, token: Address): bigint => (payers.get(token) ?? []).reduce((sum, { money }) => sum + money, 0n);

export type SyncOptions = {
  /** The last block to read. It has to be a safe one, because nothing is read twice. */
  toBlock: bigint;
  /** Where to start with a token that is new. Null when that is not known yet. */
  creationBlock: (token: Address) => Promise<bigint | null>;
  /** The first block that a period may still ask about. */
  neededFrom: (token: Address) => Promise<bigint>;
  payers: () => Promise<Payers>;
  limits: StoreLimits;
  signal?: AbortSignal;
  checkEvery?: number;
};

/** How many transfers each token got since the last look at how much is stored. */
const unchecked = new WeakMap<TransferStore, Map<Address, number>>();

/**
 * Reads on from where the last call stopped. Several tokens share their queries, so only one that
 * comes alone can be new. Throws TokenTooLarge when a token, not always one of these, has to go.
 */
export async function syncTransfers(client: PublicClient, store: TransferStore, tokens: readonly Address[], options: SyncOptions): Promise<void> {
  const { toBlock, signal, neededFrom, payers, limits, checkEvery = CHECK_EVERY } = options;
  const next = await store.nextBlocks(tokens);
  const [alone, ...company] = tokens;
  if (alone !== undefined && company.length === 0 && !next.has(alone)) {
    const created = await options.creationBlock(alone);
    if (created === null) return;
    await store.start(alone, created);
    next.set(alone, created);
  }
  const [first, ...others] = next.keys();
  if (first === undefined) return;
  let left: ReadonlySet<Address> = new Set([first, ...others]);
  let from = [...next.values()].reduce((earliest, block) => (block < earliest ? block : earliest));
  const query = {
    address: others.length === 0 ? first : [first, ...others], topics: transferTopics(), fromBlock: from, toBlock,
    ...(signal === undefined ? {} : { signal }),
  };
  await readLogs(client, query, async (logs, upTo) => {
    const parts = new Map<Address, Transfer[]>([...left].map((token) => [token, []]));
    for (const log of logs) {
      const transfer = parseTransfer(log);
      if (transfer !== null) parts.get(log.address)?.push(transfer);
    }
    left = await store.append(parts, from, upTo + 1n);
    from = upTo + 1n;
    const news = unchecked.get(store) ?? new Map<Address, number>();
    unchecked.set(store, news);
    for (const [token, { length }] of parts) if (length > 0) news.set(token, (news.get(token) ?? 0) + length);
    if ([...news.values()].reduce((sum, count) => sum + count, 0) >= checkEvery) {
      for (const token of [...news.keys()]) {
        news.delete(token);
        await makeRoom(store, token, () => neededFrom(token), limits);
      }
      await shareRoom(store, limits, payers);
    }
    return left.size > 0;
  });
}

/** How long one group of tokens may keep the others waiting. The next round goes on from where it stopped. */
const TURN_MS = 30_000;

export type TurnOptions = Omit<SyncOptions, "signal"> & {
  signal: AbortSignal;
  /** Says how it went for a token. The error is null when it worked. One that is too large has to be given up. */
  report: (token: Address, error: Error | null) => Promise<void> | void;
  turnMs?: number;
};

/** Reads one round of tokens. One that fails, or that takes very long, doesn't stop the others. */
export async function syncInTurns(
  client: PublicClient, store: TransferStore, candidates: readonly Candidate[], rounds: TokenRounds, options: TurnOptions,
): Promise<void> {
  const { signal, report, turnMs = TURN_MS, toBlock } = options;
  const { apart } = rounds;
  const wanted = new Set(candidates.map(({ token }) => token));
  for (const token of apart) if (!wanted.has(token)) apart.delete(token);
  const groups = takeTurns(candidates, toBlock, rounds);
  rounds.round += 1;
  for (const group of groups) {
    signal.throwIfAborted();
    const turn = AbortSignal.timeout(turnMs);
    try {
      await syncTransfers(client, store, group, { ...options, signal: AbortSignal.any([signal, turn]) });
      for (const token of group) {
        apart.delete(token);
        await report(token, null);
      }
    } catch (cause) {
      if (signal.aborted) throw cause;
      const error = cause instanceof Error ? cause : new Error(String(cause));
      if (error instanceof TokenTooLarge) await report(error.token, error);
      else if (group.length > 1) for (const token of group) apart.add(token);
      else if (!turn.aborted) for (const token of group) await report(token, error);
    }
  }
}

/**
 * Sums up the transfers that no epoch can ask about any more. A token with too many also loses some
 * that one could ask about. That only hurts a distributor that has had nothing to pay for as long
 * as three full epochs last, because the others never fall so far behind.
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
export async function shareRoom(store: TransferStore, { inTotal }: Pick<StoreLimits, "inTotal">, payers: () => Promise<Payers>): Promise<void> {
  let known: Payers | null = null;
  for (;;) {
    const sizes = (await store.sizes()).map((size) => ({ ...size, rows: size.transfers + size.accounts }));
    if (sizes.reduce((sum, { rows }) => sum + rows, 0) <= inTotal) return;
    const behind = (known ??= await payers());
    const share = ({ token, rows }: { token: Address; rows: number }) => (BigInt(rows) * 1_000_000n) / (moneyBehind(behind, token) + 1n);
    const [first] = sizes.sort((a, b) => (share(a) > share(b) ? -1 : share(a) < share(b) ? 1 : 0));
    if (first === undefined) return;
    if (first.accounts >= first.transfers) throw new TokenTooLarge(first.token, "takes more space than there is for it");
    await store.sumUp(first.token, await store.startOfNewest(first.token, Math.floor(first.transfers / 2)));
  }
}

/** Reading a token again can take hours, and it may end the same way. So one at a time, and each only once in a while. */
const AGAIN_EVERY_MS = 6 * 3_600_000;
const SAME_AGAIN_EVERY_MS = 7 * 86_400_000;

/**
 * A token can lose transfers that a distributor still needs, while there is no money behind it and
 * others take the space. Once there is, it is read again from its start. Of all distributors that pay
 * its holders, only the one with the most money counts: a stranger could otherwise have a token read
 * again whenever he likes, and the others would have to wait each time. A token that has too many
 * transfers of its own would lose them again. `times` says when each token was read again last.
 * Returns the token, or null when there is none.
 */
export async function readLostAgain(
  store: TransferStore, finder: BlockFinder, payers: Payers, safe: BlockTime, times: Map<Address, number>, { keptPerToken }: Pick<StoreLimits, "keptPerToken">,
): Promise<Address | null> {
  const now = Date.now();
  if ([...times.values()].some((time) => time > now - AGAIN_EVERY_MS)) return null;
  const byMoney = (a: Payer, b: Payer) => (a.money > b.money ? -1 : a.money < b.money ? 1 : a.since < b.since ? -1 : 1);
  const heaviest = [...payers]
    .flatMap(([token, some]) => [...some].sort(byMoney).slice(0, 1).map((payer) => ({ token, ...payer })))
    .filter(({ token, money, since }) => money > 0n && since <= safe.timestamp && (times.get(token) ?? 0) < now - SAME_AGAIN_EVERY_MS)
    .sort(byMoney);
  finder.settle(safe);
  for (const { token, since } of heaviest) {
    const stored = await store.read((view) => view.stored(token));
    if (stored === null || stored.from === 0n || stored.from <= (await finder.firstAtOrAfter(since))) continue;
    if ((await store.count(token)) >= keptPerToken) continue;
    await store.forget(token);
    times.set(token, now); // only now, because the database can refuse
    return token;
  }
  return null;
}
