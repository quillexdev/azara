// Keeps a copy of every transfer of a token. The indexer and the attester both do this,
// each from its own RPC into its own tables.
import type { Address, Transfer } from "@azara/protocol";
import type { PublicClient } from "viem";
import { balancesAt } from "./balances.ts";
import type { TransferStore } from "./balances.ts";
import { parseTransfer, readLogs, transferTopics } from "./logs.ts";

/** After this many old transfers, their sum replaces them. A long history would fill the disk. */
const TRANSFERS_PER_CHECKPOINT = 100_000;

export type SyncOptions = {
  /** The last block to read. It has to be a safe one, because nothing is read twice. */
  toBlock: bigint;
  /** Where to start with a token that is new. */
  creationBlock: () => Promise<bigint>;
  /** The first block that an epoch may still ask about. */
  neededFrom: () => Promise<bigint>;
  signal?: AbortSignal;
  transfersPerCheckpoint?: number;
};

export async function syncTransfers(
  client: PublicClient,
  store: TransferStore,
  token: Address,
  options: SyncOptions,
): Promise<void> {
  const { toBlock, signal, transfersPerCheckpoint = TRANSFERS_PER_CHECKPOINT } = options;
  let next = await store.nextBlock(token);
  if (next === null) {
    next = await options.creationBlock();
    await store.start(token, next);
  }
  let sinceCheckpoint = 0;
  const query = { address: token, topics: transferTopics(), fromBlock: next, toBlock, ...(signal === undefined ? {} : { signal }) };
  await readLogs(client, query, async (logs, upTo) => {
    const transfers = logs.map(parseTransfer).filter((transfer): transfer is Transfer => transfer !== null);
    const block = upTo + 1n;
    await store.append(token, transfers, block);
    sinceCheckpoint += transfers.length;
    if (sinceCheckpoint < transfersPerCheckpoint || block > (await options.neededFrom())) return;
    await store.saveCheckpoint(token, { block, balances: await balancesAt(store, token, block) });
    await store.prune(token, block);
    sinceCheckpoint = 0;
  });
}
