// Reads event logs in ranges that adapt to the RPC. Providers allow anything from 100
// to 100,000 blocks per query, and some limit the number of logs instead.
import { setTimeout as sleep } from "node:timers/promises";
import type { Address, Hex, Transfer } from "@azara/protocol";
import { encodeEventTopics, erc20Abi, numberToHex } from "viem";
import type { PublicClient, RpcLog } from "viem";
import { hasTooManyAddresses, isRefusal, isTooBusy, isTooLong } from "./rpc-errors.ts";

export type Log = {
  address: Address;
  blockNumber: bigint;
  blockHash: Hex;
  logIndex: number;
  transactionHash: Hex;
  topics: Hex[];
  data: Hex;
};

export type LogQuery = {
  address?: Address | readonly Address[];
  /** One entry per topic. Null matches anything, a list matches any of its values. */
  topics?: readonly (Hex | readonly Hex[] | null)[];
  fromBlock: bigint;
  /** Included. */
  toBlock: bigint;
  signal?: AbortSignal;
};

const FIRST_SPAN = 10_000n;
/** The most that the RPCs of the indexer and the API accept. See reports/run-1/S1.md. */
const LARGEST_SPAN = 10_000_000n;
/** An answer this long may have been cut off without saying so. */
const SUSPICIOUS_LENGTH = 10_000;
/** Ranges are chosen to hold about this many logs, which leaves room for a busier stretch. */
const LOGS_PER_QUERY = 5_000n;
/** How much longer the next range may be at most. */
const GROWTH = 4n;
const FAILURES_AT_ONE_BLOCK = 4;
/** How often in a row an RPC may be too busy. The transport has waited a few seconds each time. */
const TIMES_TOO_BUSY = 5;
const BUSY_PAUSE_MS = 3_000;
const FIRST_PATIENCE = 4;
const LONGEST_PATIENCE = 100;
const REMEMBERED_PACES = 1_000;

/** What earlier queries taught about the logs of one contract. */
type Pace = {
  /** How many blocks to ask for next. */
  span: bigint;
  /** The last length that worked, or 0. */
  worked: bigint;
  /** The shortest length that was refused. */
  refused: bigint | null;
  /** How many answers have to come before a refused length is tried once more. */
  patience: number;
  /** Answers since a length was refused or tried again. */
  waited: number;
};
const paces = new WeakMap<PublicClient, Map<string, Pace>>();
/** How many addresses fit into one query, once an RPC has refused some. */
const mostAddresses = new WeakMap<PublicClient, number>();

/** Every contract has its own pace, because a busy one allows only short ranges and a quiet one any. Those that are read together share one. */
function paceOf(client: PublicClient, address: LogQuery["address"]): Pace {
  const known = paces.get(client) ?? new Map<string, Pace>();
  paces.set(client, known);
  const key = typeof address === "string" ? address : `${address?.[0] ?? "everything"} and ${address?.length ?? 0}`;
  const pace = known.get(key) ?? { span: FIRST_SPAN, worked: 0n, refused: null, patience: FIRST_PATIENCE, waited: 0 };
  known.delete(key);
  known.set(key, pace);
  const [oldest] = known.keys();
  if (known.size > REMEMBERED_PACES && oldest !== undefined) known.delete(oldest);
  return pace;
}

const smallest = (first: bigint, ...others: bigint[]) => others.reduce((least, value) => (value < least ? value : least), first);

/** Chooses the next length after an answer with this many logs. */
function speedUp(pace: Pace, logs: number): void {
  const { span } = pace;
  pace.worked = span;
  pace.waited += 1;
  if (pace.refused !== null && span >= pace.refused) {
    pace.refused = null;
    pace.patience = FIRST_PATIENCE;
  }
  const byLogs = logs === 0 ? LARGEST_SPAN : (span * LOGS_PER_QUERY) / BigInt(logs);
  const wanted = smallest(span * GROWTH, byLogs, LARGEST_SPAN);
  if (pace.refused === null || wanted < pace.refused) {
    pace.span = wanted > 0n ? wanted : 1n;
  } else if (pace.waited >= pace.patience) {
    // It may have been refused for a stretch with many logs, which can be over by now.
    pace.span = wanted;
    pace.waited = 0;
    pace.patience = Math.min(pace.patience * 2, LONGEST_PATIENCE);
  } else {
    // Close in on it from below, but not for less than a tenth.
    const middle = (span + pace.refused) / 2n;
    if ((middle - span) * 10n > span) pace.span = middle;
  }
}

function slowDown(pace: Pace, asked: bigint): void {
  pace.refused = pace.refused === null ? asked : smallest(pace.refused, asked);
  pace.waited = 0;
  // Back to the length that worked. When that was refused, halve it.
  if (pace.worked >= asked) pace.worked = 0n;
  const half = asked / 2n > 0n ? asked / 2n : 1n;
  pace.span = pace.worked > 0n ? pace.worked : half;
}

async function getLogs(client: PublicClient, query: LogQuery, fromBlock: bigint, toBlock: bigint): Promise<Log[]> {
  const addresses = typeof query.address === "object" ? query.address : [];
  const most = mostAddresses.get(client) ?? Infinity;
  if (addresses.length > most) {
    let logs: Log[] = [];
    for (let at = 0; at < addresses.length; at += most) {
      query.signal?.throwIfAborted();
      logs = logs.concat(await getLogs(client, { ...query, address: addresses.slice(at, at + most) }, fromBlock, toBlock));
    }
    return logs.sort(byPosition);
  }
  const filter = {
    ...(query.address === undefined ? {} : { address: query.address as Hex | Hex[] }),
    ...(query.topics === undefined ? {} : { topics: query.topics as (Hex | Hex[] | null)[] }),
    fromBlock: numberToHex(fromBlock),
    toBlock: numberToHex(toBlock),
  };
  try {
    return inOrder(await client.request({ method: "eth_getLogs", params: [filter] }));
  } catch (error) {
    if (addresses.length < 2 || !hasTooManyAddresses(error)) throw error;
    mostAddresses.set(client, Math.floor(addresses.length / 2));
    return await getLogs(client, query, fromBlock, toBlock);
  }
}

const byPosition = (a: Log, b: Log) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1);

function inOrder(logs: readonly RpcLog[]): Log[] {
  return logs
    .flatMap(({ address, blockNumber, blockHash, logIndex, transactionHash, topics, data, removed }) => {
      const isMined = blockNumber !== null && blockHash !== null && logIndex !== null && transactionHash !== null;
      if (!isMined || removed) return [];
      return [{
        address: address.toLowerCase() as Address,
        blockNumber: BigInt(blockNumber),
        blockHash,
        logIndex: Number(logIndex),
        transactionHash,
        topics: [...topics],
        data,
      }];
    })
    .sort(byPosition);
}

/** Whether a query asks for this log. The same rules as those of `eth_getLogs`, where nothing and an empty list match anything. */
function matches({ address, topics = [] }: LogQuery, log: Log): boolean {
  const isWanted = (wanted: string | readonly string[] | null | undefined, found = "") => {
    const values = [wanted ?? []].flat();
    return values.length === 0 || values.some((value) => value.toLowerCase() === found.toLowerCase());
  };
  return topics.length <= log.topics.length && isWanted(address, log.address) && topics.every((topic, i) => isWanted(topic, log.topics[i]));
}

/**
 * Reads one block. An RPC refuses a query that finds too many logs, also in a single block, and
 * anybody can fill one for a few cents. The receipts of its transactions hold the same logs, and
 * no RPC limits them. They can be long, so `pacedHttp` takes a longer answer for them than for others.
 */
async function getLogsOfBlock(client: PublicClient, query: LogQuery, block: bigint): Promise<Log[]> {
  const logs = await getLogs(client, query, block, block).catch((error: unknown) => {
    if (isRefusal(error) || isTooLong(error)) return null;
    throw error;
  });
  if (logs !== null && logs.length < SUSPICIOUS_LENGTH) return logs;
  const receipts = await client.request({ method: "eth_getBlockReceipts", params: [numberToHex(block)] });
  if (receipts === null) throw new Error(`the RPC has no receipts for block ${block}`);
  return inOrder(receipts.flatMap((receipt) => receipt.logs)).filter((log) => matches(query, log));
}

/**
 * Hands every matching log to `sink` in chain order, one range at a time. `upTo` is the
 * last block that is covered so far, so the caller can store it as its progress. A sink
 * that returns false has enough, and nothing more is read.
 */
export async function readLogs(
  client: PublicClient,
  query: LogQuery,
  sink: (logs: Log[], upTo: bigint) => Promise<unknown>,
): Promise<void> {
  const pace = paceOf(client, query.address);
  const rest = (ms: number) => sleep(ms, undefined, query.signal === undefined ? {} : { signal: query.signal });
  let from = query.fromBlock;
  let failures = 0;
  let timesTooBusy = 0;
  while (from <= query.toBlock) {
    query.signal?.throwIfAborted();
    const span = pace.span;
    const last = from + span - 1n < query.toBlock ? from + span - 1n : query.toBlock;
    const asked = last - from + 1n;
    let logs: Log[];
    try {
      logs = asked === 1n ? await getLogsOfBlock(client, query, from) : await getLogs(client, query, from, last);
    } catch (error) {
      if (isTooBusy(error)) {
        timesTooBusy += 1;
        if (timesTooBusy > TIMES_TOO_BUSY) throw error;
        await rest(BUSY_PAUSE_MS * timesTooBusy);
        continue;
      }
      // Other failures can mean that the range is too long, unless the RPC doesn't answer at all.
      if (!isRefusal(error)) await client.request({ method: "eth_blockNumber" });
      failures = asked === 1n ? failures + 1 : 0;
      if (failures >= FAILURES_AT_ONE_BLOCK) throw error;
      if (failures > 0) await rest(250 * 2 ** failures);
      slowDown(pace, asked);
      continue;
    }
    failures = 0;
    timesTooBusy = 0;
    if (logs.length >= SUSPICIOUS_LENGTH && asked > 1n) {
      slowDown(pace, asked);
      continue;
    }
    if (asked === span) speedUp(pace, logs.length); // a shorter query says nothing about the limit
    if ((await sink(logs, last)) === false) return;
    from = last + 1n;
  }
}

const [TRANSFER] = encodeEventTopics({ abi: erc20Abi, eventName: "Transfer" });

/** The topic filter for ERC-20 transfers, optionally only to certain accounts. */
export function transferTopics(to?: readonly Address[]): (Hex | readonly Hex[] | null)[] {
  return to === undefined ? [TRANSFER] : [TRANSFER, null, to.map(addressToTopic)];
}

export function addressToTopic(address: Address): Hex {
  return `0x${address.slice(2).padStart(64, "0")}`;
}

function topicToAddress(topic: Hex): Address {
  return `0x${topic.slice(26)}`;
}

/**
 * The transfer in a log, or null when it doesn't change any balance: an amount of zero, a
 * transfer to oneself, or an event with the same name but other fields, as NFTs have.
 */
export function parseTransfer(log: Log): Transfer | null {
  const [name, from, to] = log.topics;
  if (name !== TRANSFER || from === undefined || to === undefined || log.topics.length !== 3 || log.data.length !== 66) {
    return null;
  }
  const transfer = {
    block: log.blockNumber,
    logIndex: log.logIndex,
    from: topicToAddress(from),
    to: topicToAddress(to),
    amount: BigInt(log.data),
  };
  return transfer.amount === 0n || transfer.from === transfer.to ? null : transfer;
}

