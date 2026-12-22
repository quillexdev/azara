// What every holder has to get, computed a second time from nothing but balances. It is written
// for this suite alone, and shares no code with the engines that it checks: those add up
// transfers, this one looks at the balances in every single block. See docs/04 section 3.
import type { Address } from "@azara/protocol";

/** What the token says about every account at the end of a block. */
export type Balances = { block: bigint; of: ReadonlyMap<Address, bigint> };

export type Shares = Map<Address, { weight: bigint; amount: bigint }>;

export type Window = {
  /** The first block of the window, and the first one after it. */
  startBlock: bigint;
  endBlock: bigint;
  /** In ascending order. No balance may change between two of them. The first is at `startBlock` or before. */
  balances: readonly Balances[];
  excluded: readonly Address[];
  pool: bigint;
  minAmount: bigint;
};

export function computeShares({ startBlock, endBlock, balances, excluded, pool, minAmount }: Window): Shares {
  const [first, ...rest] = balances;
  if (first === undefined || first.block > startBlock) throw new Error("nobody noted the balances at the start of the window");
  const weights = new Map<Address, bigint>();
  let current = first.of;
  for (let block = startBlock; block < endBlock; block++) {
    for (let next = rest[0]; next !== undefined && next.block <= block; next = rest[0]) {
      current = next.of;
      rest.shift();
    }
    for (const [account, balance] of current) {
      if (!excluded.includes(account)) weights.set(account, (weights.get(account) ?? 0n) + balance);
    }
  }
  let all = 0n;
  for (const weight of weights.values()) all += weight;
  const shares: Shares = new Map();
  for (const [account, weight] of weights) {
    const amount = all === 0n ? 0n : (pool * weight) / all;
    if (amount > 0n && amount >= minAmount) shares.set(account, { weight, amount });
  }
  return shares;
}
