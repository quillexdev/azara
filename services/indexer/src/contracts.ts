// Follows the factories, the distributors, the splitters and the funds that reach a
// distributor. Blocks after the safe one are read again in every round, so a
// reorganisation or a log that an RPC left out repairs itself.
import { blockTime, safeBlock } from "@azara/chain/blocks";
import type { BlockTime } from "@azara/chain/blocks";
import type { ChainConfig } from "@azara/chain/config";
import { addressToTopic, readLogs, transferTopics } from "@azara/chain/logs";
import type { Log, LogQuery } from "@azara/chain/logs";
import { chunk } from "@azara/db";
import type { Db, Tx } from "@azara/db";
import { chainCursors, chainEvents, chainHead, distributors, factories, splitters } from "@azara/db/schema";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi, factoryAbi } from "@azara/protocol/abi";
import type { Logger, Watch } from "@azara/shared";
import { and, asc, eq, gte, lt, lte, max, sql } from "drizzle-orm";
import { BlockNotFoundError, decodeEventLog, encodeEventTopics } from "viem";
import type { Hex, PublicClient } from "viem";
import { applyEvents, rebuild } from "./events.ts";
import type { ChainEvent } from "./events.ts";

export const CONTRACTS = "contracts";

/** So much is read before the progress is stored. */
const BLOCKS_PER_STEP = 500_000n;
/** Every block with new events costs one request, so a step ends after this many of them. */
const EVENT_BLOCKS_PER_STEP = 500;
/** Anybody can cause a million events within minutes, and all of a step are in memory at once. */
const EVENTS_PER_STEP = 20_000;
const ADDRESSES_PER_QUERY = 500;

export type SyncContext = {
  db: Db;
  client: PublicClient;
  config: Pick<ChainConfig, "assets" | "safeMode">;
  log: Logger;
  watch: Watch;
  signal: AbortSignal;
  eventBlocksPerStep?: number;
  eventsPerStep?: number;
};

/** Reads everything up to the newest block. */
export async function syncContracts(context: SyncContext): Promise<{ latest: BlockTime; safe: BlockTime }> {
  const { db, client, config, signal } = context;
  const latest = await blockTime(client, "latest");
  const safe = await safeBlock(client, config.safeMode);
  const [cursor] = await db.select().from(chainCursors).where(eq(chainCursors.stream, CONTRACTS));
  let next = cursor?.nextBlock ?? latest.number + 1n;
  if (next > latest.number) await storeHead(db, latest, safe);
  // Once something could not be stored, the progress stays there, and the next round reads it again.
  let isComplete = true;
  while (next <= latest.number) {
    signal.throwIfAborted();
    const last = next + BLOCKS_PER_STEP - 1n;
    const range = { fromBlock: next, toBlock: last < latest.number ? last : latest.number };
    const step = await syncRange(context, range, isComplete ? safe.number : null, { latest, safe });
    isComplete &&= step.isComplete;
    next = step.upTo + 1n;
  }
  return { latest, safe };
}

export async function storeHead(db: Db | Tx, latest: BlockTime, safe: BlockTime): Promise<void> {
  const values = {
    latestBlock: latest.number, latestTime: latest.timestamp, safeBlock: safe.number, safeTime: safe.timestamp,
    updatedAt: sql`now()`,
  };
  await db.insert(chainHead).values(values).onConflictDoUpdate({ target: chainHead.id, set: values });
}

const idOf = ({ blockNumber, logIndex, blockHash }: Pick<ChainEvent, "blockNumber" | "logIndex" | "blockHash">) =>
  `${blockNumber}:${logIndex}:${blockHash}`;

/**
 * Compares a range of blocks with what is stored, and stores what is different. Returns the
 * last block that it got to. The progress is only noted up to the safe block, and not at all
 * when `safe` is null or when a distributor could not be brought up to date. The last range stores
 * `head` in the same step, so that nobody sees what happened in a block without the block itself.
 */
async function syncRange(
  context: SyncContext,
  { fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint },
  safe: bigint | null,
  head: { latest: BlockTime; safe: BlockTime },
): Promise<{ upTo: bigint; isComplete: boolean }> {
  const { db, client, log, watch, eventBlocksPerStep = EVENT_BLOCKS_PER_STEP } = context;
  const { events: found, readUpTo } = await readRange(context, fromBlock, toBlock);
  const rows = await db
    .select()
    .from(chainEvents)
    .where(and(gte(chainEvents.blockNumber, fromBlock), lte(chainEvents.blockNumber, readUpTo)))
    .orderBy(asc(chainEvents.blockNumber), asc(chainEvents.logIndex));
  const stored = rows.filter((event) => !isEmptyPayment(event)); // an earlier version kept those
  const [foundIds, storedIds] = [new Set(found.map(idOf)), new Set(stored.map(idOf))];
  const added = found.filter((event) => !storedIds.has(idOf(event)));
  const blocks = [...new Set(added.map(({ blockNumber }) => blockNumber))];
  const upTo = blocks.length > eventBlocksPerStep ? (blocks[eventBlocksPerStep - 1] ?? readUpTo) : readUpTo;

  const gone = stored.filter((event) => event.blockNumber <= upTo && !foundIds.has(idOf(event)));
  await confirmReorg(client, gone);
  const fresh = await addTimes(context, added.filter(({ blockNumber }) => blockNumber <= upTo));

  let isComplete = true;
  await db.transaction(async (tx) => {
    for (const distributor of new Set([...gone, ...fresh].map((event) => event.distributor))) {
      const isOwn = (event: ChainEvent) => event.distributor === distributor;
      try {
        // On its own, so that one with impossible values doesn't stop all the others.
        await tx.transaction((own) => bringUpToDate(own, distributor, gone.filter(isOwn), fresh.filter(isOwn)));
        watch.worked(distributor);
      } catch (error) {
        isComplete = false;
        log.warn({ err: error, distributor }, "could not apply the events of a distributor");
        watch.failed(distributor, `the events of ${distributor} could not be applied for minutes`, { reason: String(error) });
      }
    }
    const nextBlock = safe !== null && safe < upTo ? safe + 1n : upTo + 1n;
    if (safe !== null && isComplete && nextBlock > fromBlock) {
      await tx.update(chainCursors).set({ nextBlock, updatedAt: sql`now()` }).where(eq(chainCursors.stream, CONTRACTS));
    }
    if (upTo === head.latest.number) await storeHead(tx, head.latest, head.safe);
  });
  return { upTo, isComplete };
}

async function bringUpToDate(tx: Tx, distributor: Address, gone: readonly ChainEvent[], fresh: readonly ChainEvent[]): Promise<void> {
  for (const { blockNumber, logIndex, blockHash } of gone) {
    await tx
      .delete(chainEvents)
      .where(and(eq(chainEvents.blockNumber, blockNumber), eq(chainEvents.logIndex, logIndex), eq(chainEvents.blockHash, blockHash)));
  }
  const [newest] = await tx
    .select({ block: max(chainEvents.blockNumber) })
    .from(chainEvents)
    .where(eq(chainEvents.distributor, distributor));
  for (const part of chunk(fresh, 2_000)) await tx.insert(chainEvents).values(part);
  // An event that turns up late belongs before some that were already applied.
  const isLate = fresh[0] !== undefined && fresh[0].blockNumber <= (newest?.block ?? -1n);
  if (gone.length > 0 || isLate) await rebuild(tx, distributor);
  else await applyEvents(tx, fresh);
}

type FoundEvent = Omit<ChainEvent, "blockTime">;

/** Every event in the range that belongs to a distributor, in chain order. It ends earlier when there are too many for one step. */
async function readRange(
  { db, client, config, signal, eventsPerStep = EVENTS_PER_STEP }: SyncContext, fromBlock: bigint, toBlock: bigint,
): Promise<{ events: FoundEvent[]; readUpTo: bigint }> {
  let events: FoundEvent[] = [];
  let readUpTo = toBlock;
  /** Adds what `distributorOf` finds a distributor for. All queries have to cover the same blocks, so when one stops early, the others do as well. */
  const read = async (query: Pick<LogQuery, "address" | "topics">, distributorOf: (log: Log) => Address | null) => {
    await readLogs(client, { ...query, fromBlock, toBlock: readUpTo, signal }, (logs, upTo) => {
      for (const log of logs) {
        const distributor = distributorOf(log);
        if (distributor !== null) events.push(toEvent(log, distributor));
      }
      if (events.length <= eventsPerStep) return Promise.resolve(true);
      // What earlier queries found behind this block comes again in the next step.
      readUpTo = upTo;
      events = events.filter(({ blockNumber }) => blockNumber <= upTo);
      return Promise.resolve(false);
    });
  };
  // What was created in this range shows up below, unless a reorganisation has undone it.
  const known = await db
    .select({ address: distributors.address, asset: distributors.asset })
    .from(distributors)
    .where(lt(distributors.createdBlock, fromBlock));
  const assetOf = new Map(known.map(({ address, asset }) => [address, asset]));
  const createdIn = new Map<Address, bigint>();
  const ownerOf = new Map<Address, Address>(known.map(({ address }) => [address, address]));
  for (const row of await db.select({ address: splitters.address, distributor: splitters.distributor }).from(splitters)) {
    ownerOf.set(row.address, row.distributor);
  }

  // The factories come first, because their events name new contracts to read.
  const factoryRows = await db.select({ address: factories.address }).from(factories);
  await read({ address: factoryRows.map(({ address }) => address) }, (log) => {
    const { eventName, args } = decodeEventLog({ abi: factoryAbi, topics: log.topics as [Hex, ...Hex[]], data: log.data });
    const distributor = args.distributor.toLowerCase() as Address;
    if (eventName === "DistributorCreated") {
      createdIn.set(distributor, log.blockNumber);
      assetOf.set(distributor, args.asset.toLowerCase() as Address);
      ownerOf.set(distributor, distributor);
    } else {
      ownerOf.set(args.splitter.toLowerCase() as Address, distributor);
    }
    return distributor;
  });

  for (const address of chunk([...ownerOf.keys()], ADDRESSES_PER_QUERY)) {
    await read({ address }, (log) => (isEmptyPayment(log) ? null : (ownerOf.get(log.address) ?? null)));
  }

  // ETH announces itself with `Funded`. A token only leaves its own Transfer event, even at an
  // address that has no contract yet. ETH leaves nothing there, so neither is listed.
  const supported = new Set(config.assets.map(({ address }) => address));
  const inTokens = [...assetOf].filter(([, asset]) => asset !== ZERO_ADDRESS && supported.has(asset));
  const tokens = [...new Set(inTokens.map(([, asset]) => asset))];
  for (const part of chunk(inTokens.map(([address]) => address), ADDRESSES_PER_QUERY)) {
    const byTopic = new Map(part.map((address) => [addressToTopic(address), address]));
    await read({ address: tokens, topics: transferTopics(part) }, (log) => {
      const distributor = byTopic.get(log.topics[2] ?? "0x");
      if (distributor === undefined || log.blockNumber < (createdIn.get(distributor) ?? 0n)) return null;
      return assetOf.get(distributor) === log.address && BigInt(log.data) > 0n ? distributor : null;
    });
  }
  events.sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
  return { events, readUpTo };
}

/** A call without any ether announces itself as well. It costs next to nothing, and says nothing. */
const [FUNDED] = encodeEventTopics({ abi: distributorAbi, eventName: "Funded" });
const isEmptyPayment = ({ topics, data }: { topics: readonly string[]; data: Hex }) => topics[0] === FUNDED && BigInt(data) === 0n;

function toEvent(log: Log, distributor: Address): FoundEvent {
  const { address, blockNumber, blockHash, logIndex, transactionHash: txHash, topics, data } = log;
  return { address, blockNumber, blockHash, logIndex, txHash, topics, data, distributor };
}

/**
 * Stored events that an RPC no longer returns are only gone when their block was
 * replaced. Otherwise the answer had a gap, and this throws so that the round is repeated.
 */
async function confirmReorg(client: PublicClient, gone: readonly ChainEvent[]): Promise<void> {
  const hashes = new Map(gone.map(({ blockNumber, blockHash }) => [blockNumber, blockHash]));
  for (const [blockNumber, blockHash] of hashes) {
    const block = await client.getBlock({ blockNumber }).catch((error: unknown) => {
      if (error instanceof BlockNotFoundError) return null;
      throw error;
    });
    if (block?.hash === blockHash) throw new Error(`the RPC left out events of block ${blockNumber}`);
  }
}

async function addTimes({ client, signal }: SyncContext, events: readonly FoundEvent[]): Promise<ChainEvent[]> {
  const times = new Map<bigint, bigint>();
  for (const { blockNumber } of events) {
    signal.throwIfAborted(); // a full step takes minutes
    if (!times.has(blockNumber)) times.set(blockNumber, (await blockTime(client, blockNumber)).timestamp);
  }
  return events.map((event) => ({ ...event, blockTime: times.get(event.blockNumber) ?? 0n }));
}
