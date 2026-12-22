// Follows the factories, the distributors, the splitters and the funds that reach a
// distributor. Blocks after the safe one are read again in every round, so a
// reorganisation or a log that an RPC left out repairs itself.
import { blockTime, safeBlock } from "@azara/chain/blocks";
import type { BlockTime } from "@azara/chain/blocks";
import type { ChainConfig } from "@azara/chain/config";
import { addressToTopic, readLogs, transferTopics } from "@azara/chain/logs";
import type { Log, LogQuery } from "@azara/chain/logs";
import type { Db } from "@azara/db";
import { chunk } from "@azara/db";
import { chainCursors, chainEvents, chainHead, distributors, factories, splitters } from "@azara/db/schema";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { factoryAbi } from "@azara/protocol/abi";
import { and, asc, eq, gte, lte, max, sql } from "drizzle-orm";
import { BlockNotFoundError, decodeEventLog } from "viem";
import type { Hex, PublicClient } from "viem";
import { applyEvents, rebuild } from "./events.ts";
import type { ChainEvent } from "./events.ts";

export const CONTRACTS = "contracts";

/** So much is read before the progress is stored. */
const BLOCKS_PER_STEP = 500_000n;
const ADDRESSES_PER_QUERY = 500;

export type SyncContext = {
  db: Db;
  client: PublicClient;
  config: Pick<ChainConfig, "assets" | "safeMode">;
  signal: AbortSignal;
};

/** Reads everything up to the newest block. */
export async function syncContracts(context: SyncContext): Promise<{ latest: BlockTime; safe: BlockTime }> {
  const { db, client, config, signal } = context;
  const latest = await blockTime(client, "latest");
  const safe = await safeBlock(client, config.safeMode);
  for (;;) {
    signal.throwIfAborted();
    const [cursor] = await db.select().from(chainCursors).where(eq(chainCursors.stream, CONTRACTS));
    if (cursor === undefined || cursor.nextBlock > latest.number) break;
    const last = cursor.nextBlock + BLOCKS_PER_STEP - 1n;
    const toBlock = last < latest.number ? last : latest.number;
    await syncRange(context, cursor.nextBlock, toBlock, safe);
    if (toBlock === latest.number) break;
  }
  await storeHead(db, latest, safe);
  return { latest, safe };
}

export async function storeHead(db: Db, latest: BlockTime, safe: BlockTime): Promise<void> {
  const values = {
    latestBlock: latest.number, latestTime: latest.timestamp, safeBlock: safe.number, safeTime: safe.timestamp,
    updatedAt: sql`now()`,
  };
  await db.insert(chainHead).values(values).onConflictDoUpdate({ target: chainHead.id, set: values });
}

async function syncRange(context: SyncContext, fromBlock: bigint, toBlock: bigint, safe: BlockTime): Promise<void> {
  const { db, client } = context;
  const found = await readRange(context, fromBlock, toBlock);
  const stored = await db
    .select()
    .from(chainEvents)
    .where(and(gte(chainEvents.blockNumber, fromBlock), lte(chainEvents.blockNumber, toBlock)))
    .orderBy(asc(chainEvents.blockNumber), asc(chainEvents.logIndex));

  const idOf = (event: Pick<ChainEvent, "blockNumber" | "logIndex" | "blockHash">) =>
    `${event.blockNumber}:${event.logIndex}:${event.blockHash}`;
  const foundIds = new Set(found.map(idOf));
  const storedIds = new Set(stored.map(idOf));
  const gone = stored.filter((event) => !foundIds.has(idOf(event)));
  await confirmReorg(client, gone);
  const fresh = await addTimes(client, found.filter((event) => !storedIds.has(idOf(event))));

  const nextBlock = (toBlock < safe.number ? toBlock : safe.number) + 1n;
  await db.transaction(async (tx) => {
    const broken = new Set(gone.map(({ distributor }) => distributor));
    for (const { blockNumber, logIndex } of gone) {
      await tx
        .delete(chainEvents)
        .where(and(eq(chainEvents.blockNumber, blockNumber), eq(chainEvents.logIndex, logIndex)));
    }
    // An event that turns up late belongs before some that were already applied.
    for (const distributor of new Set(fresh.map((event) => event.distributor))) {
      const [newest] = await tx
        .select({ block: max(chainEvents.blockNumber) })
        .from(chainEvents)
        .where(eq(chainEvents.distributor, distributor));
      const first = fresh.find((event) => event.distributor === distributor);
      if (first !== undefined && first.blockNumber <= (newest?.block ?? -1n)) broken.add(distributor);
    }
    for (const part of chunk(fresh, 2_000)) await tx.insert(chainEvents).values(part);
    await applyEvents(tx, fresh.filter(({ distributor }) => !broken.has(distributor)));
    for (const distributor of broken) await rebuild(tx, distributor);
    if (nextBlock > fromBlock) {
      await tx.update(chainCursors).set({ nextBlock, updatedAt: sql`now()` }).where(eq(chainCursors.stream, CONTRACTS));
    }
  });
}

type FoundEvent = Omit<ChainEvent, "blockTime">;

/** Every event in the range that belongs to a distributor, in chain order. */
async function readRange({ db, client, config, signal }: SyncContext, fromBlock: bigint, toBlock: bigint): Promise<FoundEvent[]> {
  const read = async (query: Pick<LogQuery, "address" | "topics">) => {
    const logs: Log[] = [];
    await readLogs(client, { ...query, fromBlock, toBlock, signal }, (part) => {
      logs.push(...part);
      return Promise.resolve();
    });
    return logs;
  };
  const known = await db.select({ address: distributors.address, asset: distributors.asset }).from(distributors);
  const assetOf = new Map(known.map(({ address, asset }) => [address, asset]));
  const ownerOf = new Map<Address, Address>(known.map(({ address }) => [address, address]));
  for (const row of await db.select({ address: splitters.address, distributor: splitters.distributor }).from(splitters)) {
    ownerOf.set(row.address, row.distributor);
  }

  // The factories come first, because their events name new contracts to read.
  const factoryRows = await db.select({ address: factories.address }).from(factories);
  const events: FoundEvent[] = [];
  for (const log of await read({ address: factoryRows.map(({ address }) => address) })) {
    const { eventName, args } = decodeEventLog({ abi: factoryAbi, topics: log.topics as [Hex, ...Hex[]], data: log.data });
    const distributor = args.distributor.toLowerCase() as Address;
    if (eventName === "DistributorCreated") {
      assetOf.set(distributor, args.asset.toLowerCase() as Address);
      ownerOf.set(distributor, distributor);
    } else {
      ownerOf.set(args.splitter.toLowerCase() as Address, distributor);
    }
    events.push(toEvent(log, distributor));
  }

  for (const address of chunk([...ownerOf.keys()], ADDRESSES_PER_QUERY)) {
    for (const log of await read({ address })) {
      const distributor = ownerOf.get(log.address);
      if (distributor !== undefined) events.push(toEvent(log, distributor));
    }
  }

  // ETH announces itself with `Funded`. A token only leaves its own Transfer event.
  const supported = new Set(config.assets.map(({ address }) => address));
  const inTokens = [...assetOf].filter(([, asset]) => asset !== ZERO_ADDRESS && supported.has(asset));
  const tokens = [...new Set(inTokens.map(([, asset]) => asset))];
  for (const part of chunk(inTokens.map(([address]) => address), ADDRESSES_PER_QUERY)) {
    for (const log of await read({ address: tokens, topics: transferTopics(part) })) {
      const distributor = part.find((address) => addressToTopic(address) === log.topics[2]);
      if (distributor !== undefined && assetOf.get(distributor) === log.address && BigInt(log.data) > 0n) {
        events.push(toEvent(log, distributor));
      }
    }
  }
  return events.sort((a, b) =>
    a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1,
  );
}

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

async function addTimes(client: PublicClient, events: readonly FoundEvent[]): Promise<ChainEvent[]> {
  const times = new Map<bigint, bigint>();
  for (const { blockNumber } of events) {
    if (!times.has(blockNumber)) times.set(blockNumber, (await blockTime(client, blockNumber)).timestamp);
  }
  return events.map((event) => ({ ...event, blockTime: times.get(event.blockNumber) ?? 0n }));
}
