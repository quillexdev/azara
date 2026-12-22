// Token balances rebuilt from Transfer events. No RPC that Azara can use keeps old
// state, so this is the only way to know a balance at an earlier block.
import { AzaraError, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Transfer } from "@azara/protocol";

/** Accounts whose balance isn't zero. One below zero shows that the events of the token don't tell everything. */
export type Balances = Map<Address, bigint>;

/** What was stored at one moment, whatever others do while it is read. */
export type TransferView = {
  /** The transfers in [from, next) are stored one by one. Null for a token nobody has started to read. */
  stored(token: Address): Promise<{ from: bigint; next: bigint } | null>;
  /** What all transfers before `from` add up to. */
  opening(token: Address): Promise<Balances>;
  /** Transfers in [from, to) in chain order, in batches. */
  transfers(token: Address, from: bigint, to: bigint): AsyncIterable<Transfer[]>;
  /** How many transfers there are in [from, to). */
  count(token: Address, from: bigint, to: bigint): Promise<number>;
};

/** What a token takes up: transfers, and accounts in the sum of the older ones. */
export type TokenSize = { token: Address; transfers: number; accounts: number };

/** Where a service keeps the transfers it has read. */
export type TransferStore = {
  read<T>(work: (view: TransferView) => Promise<T>): Promise<T>;
  /** Every transfer before this block has been read. Null for a token nobody has started to read. */
  nextBlock(token: Address): Promise<bigint | null>;
  /** The same for many tokens at once. Those that nobody has started to read are left out. */
  nextBlocks(tokens: readonly Address[]): Promise<Map<Address, bigint>>;
  /** Starts a token at the block that created it, unless it was started before. */
  start(token: Address, block: bigint): Promise<void>;
  /**
   * Stores the transfers in the blocks [from, next) and moves the tokens on to `next`, all in one step. A
   * token that is further already only gets what is new to it. One that is not as far as `from` was
   * forgotten in the meantime, and gets nothing, because it would miss what comes before. Returns the others.
   */
  append(parts: ReadonlyMap<Address, readonly Transfer[]>, from: bigint, next: bigint): Promise<Set<Address>>;
  /** How many transfers of a token are stored, or how many of them before a block. */
  count(token: Address, before?: bigint): Promise<number>;
  /** What every token takes up. Slow, because it counts everything. */
  sizes(): Promise<TokenSize[]>;
  /** The first block from which on there are at most `count` transfers. */
  startOfNewest(token: Address, count: number): Promise<bigint>;
  /** Replaces every transfer before `block` by what they add up to, and returns how many accounts have a balance. */
  sumUp(token: Address, block: bigint): Promise<number>;
  /** Forgets a token, so that it is read again from the start. */
  forget(token: Address): Promise<void>;
};

/** Older transfers were replaced by their sum, so nobody can tell any more what a balance was before that. */
export class HistoryGone extends AzaraError {
  constructor(token: Address, from: bigint) {
    super("CAPACITY_EXCEEDED", `the transfers of ${token} before block ${from} are summed up, and the period starts earlier`);
  }
}

/** Works through a transfer. A balance below zero stays visible, for whoever has to judge the token. */
export function applyTransfer(balances: Balances, { from, to, amount }: Transfer): void {
  if (from !== ZERO_ADDRESS) change(balances, from, -amount);
  if (to !== ZERO_ADDRESS) change(balances, to, amount);
}

function change(balances: Balances, account: Address, by: bigint): void {
  const balance = (balances.get(account) ?? 0n) + by;
  if (balance === 0n) balances.delete(account);
  else balances.set(account, balance);
}

/** Makes sure that every transfer in [from, to) is stored one by one, and returns where those begin. */
export async function requireHistory(view: TransferView, token: Address, from: bigint, to: bigint): Promise<bigint> {
  const stored = await view.stored(token);
  if (stored === null || stored.next < to) {
    throw new AzaraError("BLOCK_NOT_FOUND", `the transfers of ${token} are not read up to block ${to} yet`);
  }
  if (from < stored.from) throw new HistoryGone(token, stored.from);
  return stored.from;
}

/** Balances after every transfer before `block`. */
export async function balancesAt(view: TransferView, token: Address, block: bigint): Promise<Balances> {
  const first = await requireHistory(view, token, block, block);
  const balances = await view.opening(token);
  for await (const batch of view.transfers(token, first, block)) {
    for (const transfer of batch) applyTransfer(balances, transfer);
  }
  for (const [account, balance] of balances) {
    if (balance >= 0n) continue;
    throw new AzaraError("RECONCILIATION_FAILED", `${account} had sent more of ${token} by block ${block} than its transfers ever gave it`);
  }
  return balances;
}
