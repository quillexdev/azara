// Reads event logs in ranges that adapt to the RPC. Providers allow anything from 100
// to 100,000 blocks per query, and some limit the number of logs instead.
import { setTimeout as sleep } from "node:timers/promises";
import type { Address, Hex, Transfer } from "@azara/protocol";
import { encodeEventTopics, erc20Abi, numberToHex } from "viem";
import type { PublicClient } from "viem";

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
const LARGEST_SPAN = 1_000_000n;
/** An answer this long may have been cut off without saying so. */
const SUSPICIOUS_LENGTH = 10_000;
const FAILURES_AT_ONE_BLOCK = 4;
const SUCCESSES_BEFORE_TRYING_MORE = 100;

/** What the last queries taught about one client. All three count blocks. */
type Pace = { span: bigint; worked: bigint; refused: bigint | null; successes: number };
const paces = new WeakMap<PublicClient, Pace>();

function paceOf(client: PublicClient): Pace {
  const known = paces.get(client);
  if (known !== undefined) return known;
  const fresh: Pace = { span: FIRST_SPAN, worked: 0n, refused: null, successes: 0 };
  paces.set(client, fresh);
  return fresh;
}

function speedUp(pace: Pace): void {
  pace.worked = pace.span;
  pace.successes += 1;
  if (pace.refused === null) {
    pace.span = pace.span * 2n < LARGEST_SPAN ? pace.span * 2n : LARGEST_SPAN;
    return;
  }
  // Close in on the limit from below, and forget it from time to time, because a
  // limit on the number of logs moves with how busy the chain is.
  if (pace.successes % SUCCESSES_BEFORE_TRYING_MORE === 0) pace.refused *= 2n;
  const middle = (pace.span + pace.refused) / 2n;
  if ((middle - pace.span) * 10n > pace.span) pace.span = middle;
}

function slowDown(pace: Pace, refused: bigint): void {
  // Back to the length that worked. When that was refused, halve it.
  if (pace.worked >= refused) pace.worked = 0n;
  const half = refused / 2n > 0n ? refused / 2n : 1n;
  pace.span = pace.worked > 0n ? pace.worked : half;
  pace.refused = refused;
}

async function getLogs(client: PublicClient, query: LogQuery, fromBlock: bigint, toBlock: bigint): Promise<Log[]> {
  const filter = {
    ...(query.address === undefined ? {} : { address: query.address as Hex | Hex[] }),
    ...(query.topics === undefined ? {} : { topics: query.topics as (Hex | Hex[] | null)[] }),
    fromBlock: numberToHex(fromBlock),
    toBlock: numberToHex(toBlock),
  };
  const logs = await client.request({ method: "eth_getLogs", params: [filter] });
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
    .sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
}

/**
 * Hands every matching log to `sink` in chain order, one range at a time. `upTo` is the
 * last block that is covered so far, so the caller can store it as its progress.
 */
export async function readLogs(
  client: PublicClient,
  query: LogQuery,
  sink: (logs: Log[], upTo: bigint) => Promise<void>,
): Promise<void> {
  const pace = paceOf(client);
  let from = query.fromBlock;
  let failures = 0;
  while (from <= query.toBlock) {
    query.signal?.throwIfAborted();
    const span = pace.span;
    const last = from + span - 1n < query.toBlock ? from + span - 1n : query.toBlock;
    const asked = last - from + 1n;
    let logs: Log[];
    try {
      logs = await getLogs(client, query, from, last);
      if (logs.length >= SUSPICIOUS_LENGTH && asked > 1n) throw new Error(`${logs.length} logs may not be all of them`);
    } catch (error) {
      // A refusal can look like any other failure, so every failure makes the range smaller.
      failures = asked === 1n ? failures + 1 : 0;
      if (failures >= FAILURES_AT_ONE_BLOCK) throw error;
      if (failures > 0) await sleep(250 * 2 ** failures, undefined, query.signal === undefined ? {} : { signal: query.signal });
      slowDown(pace, asked);
      continue;
    }
    failures = 0;
    await sink(logs, last);
    if (asked === span) speedUp(pace); // a shorter query says nothing about the limit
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

