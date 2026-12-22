// Token balances rebuilt from Transfer events. No RPC that Azara can use keeps old
// state, so this is the only way to know a balance at an earlier block.
import { AzaraError, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Transfer } from "@azara/protocol";

/** Accounts with a balance above zero. */
export type Balances = Map<Address, bigint>;

export type Checkpoint = { block: bigint; balances: Balances };

/** Where a service keeps the transfers it has read. */
export type TransferStore = {
  /** Every transfer before this block is stored. Null for a token nobody has started to read. */
  nextBlock(token: Address): Promise<bigint | null>;
  /** Starts a token at the block that created it, unless it was started before. */
  start(token: Address, block: bigint): Promise<void>;
  /** Stores transfers and moves `nextBlock` forward in one step. */
  append(token: Address, transfers: readonly Transfer[], nextBlock: bigint): Promise<void>;
  /** Transfers in [from, to) in chain order, in batches. */
  transfers(token: Address, from: bigint, to: bigint): AsyncIterable<Transfer[]>;
  /** How many transfers are stored, for all tokens or for one, or for one in [from, to). */
  count(token?: Address, from?: bigint, to?: bigint): Promise<number>;
  /** The token with the most stored transfers. Slow, because it counts all of them. */
  largest(): Promise<Address | null>;
  /** The newest checkpoint at or before `block`. */
  checkpoint(token: Address, block: bigint): Promise<Checkpoint | null>;
  checkpointBlock(token: Address, block: bigint): Promise<bigint | null>;
  saveCheckpoint(token: Address, checkpoint: Checkpoint): Promise<void>;
  /** Deletes what a checkpoint already sums up, if nobody asks about blocks before `needed`. */
  prune(token: Address, needed: bigint): Promise<void>;
  /** Forgets a token, so that it is read again from the start. */
  forget(token: Address): Promise<void>;
};

export function applyTransfer(balances: Balances, { from, to, amount, block }: Transfer): void {
  if (from !== ZERO_ADDRESS) {
    const left = (balances.get(from) ?? 0n) - amount;
    if (left < 0n) {
      throw new AzaraError(
        "RECONCILIATION_FAILED",
        `${from} sent more at block ${block} than its transfers ever gave it`,
      );
    }
    if (left === 0n) balances.delete(from);
    else balances.set(from, left);
  }
  if (to !== ZERO_ADDRESS) balances.set(to, (balances.get(to) ?? 0n) + amount);
}

/** Balances after every transfer before `block`. */
export async function balancesAt(store: TransferStore, token: Address, block: bigint): Promise<Balances> {
  const known = await store.nextBlock(token);
  if (known === null || known < block) {
    throw new AzaraError("BLOCK_NOT_FOUND", `the transfers of ${token} are not read up to block ${block} yet`);
  }
  const start = await store.checkpoint(token, block);
  const balances: Balances = new Map(start?.balances);
  for await (const batch of store.transfers(token, start?.block ?? 0n, block)) {
    for (const transfer of batch) applyTransfer(balances, transfer);
  }
  return balances;
}
