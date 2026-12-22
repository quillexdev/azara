// Keeps a copy of every transfer of a token. The indexer and the attester both do this,
// each from its own RPC into its own tables.
import { AzaraError } from "@azara/protocol";
import type { Address, Transfer } from "@azara/protocol";
import type { PublicClient } from "viem";
import { balancesAt } from "./balances.ts";
import type { TransferStore } from "./balances.ts";
import { parseTransfer, readLogs, transferTopics } from "./logs.ts";

/** The most transfers that one epoch may contain. See docs/02 section 7. */
export const MAX_TRANSFERS = 500_000;

/** After this many new transfers, old ones are replaced by their sum. */
const CHECK_EVERY = 100_000;
/** A token that needs more space than this is given up. It could fill the disk for everybody. */
const MAX_STORED_PER_TOKEN = 3 * MAX_TRANSFERS;
/** When all tokens together need more than this, the largest one is given up. */
const MAX_STORED = 8 * MAX_TRANSFERS;

export type SyncOptions = {
  /** The last block to read. It has to be a safe one, because nothing is read twice. */
  toBlock: bigint;
  /** Where to start with a token that is new. */
  creationBlock: () => Promise<bigint>;
  /** The first block that an epoch may still ask about. */
  neededFrom: () => Promise<bigint>;
  signal?: AbortSignal;
  checkEvery?: number;
};

/** New transfers since the last look at how much is stored. */
const unchecked = new WeakMap<TransferStore, Map<Address, number>>();

/** Reads on from where the last call stopped. Throws CAPACITY_EXCEEDED for a token that is too busy to follow. */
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
    const block = upTo + 1n;
    await store.append(token, transfers, block);
    const count = (counts.get(token) ?? 0) + transfers.length;
    counts.set(token, count < checkEvery ? count : 0);
    if (count < checkEvery) return;
    const needed = await neededFrom();
    await compactTransfers(store, token, needed < block ? needed : block, checkEvery);
  });
}

/** Replaces the transfers before `needed` by their sum, once there are enough of them. */
export async function compactTransfers(
  store: TransferStore,
  token: Address,
  needed: bigint,
  atLeast = CHECK_EVERY,
): Promise<void> {
  const summedUp = (await store.checkpointBlock(token, needed)) ?? 0n;
  if ((await store.count(token, summedUp, needed)) >= atLeast) {
    await store.saveCheckpoint(token, { block: needed, balances: await balancesAt(store, token, needed) });
  }
  await store.prune(token, needed);
  const own = await store.count(token);
  const isTooMuch =
    own > MAX_STORED_PER_TOKEN ||
    // Busy tokens that somebody names on purpose must not push out a quiet one.
    (own > CHECK_EVERY && (await store.count()) > MAX_STORED && (await store.largest()) === token);
  if (isTooMuch) {
    throw new AzaraError("CAPACITY_EXCEEDED", `${token} has ${own} transfers that cannot be summed up yet`);
  }
}
