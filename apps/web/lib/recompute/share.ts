// What one address gets out of a recomputed epoch.
import type { Address } from "@azara/protocol";
import type { Computed } from "./compare.ts";

export type Share = {
  amount: bigint;
  /** What the address held on average in the blocks of the period, in the smallest unit. Null for a fixed list. */
  average: bigint | null;
};

/** Null when the address gets nothing, for whatever reason. */
export function shareOf({ header, result }: Computed, account: Address): Share | null {
  const payout = result?.payouts.find((item) => item.account === account);
  if (header === null || payout === undefined) return null;
  // The weight is the sum of the balances at the end of every block, see docs/04 section 3.
  const blocks = header.endBlock - header.startBlock;
  return { amount: payout.amount, average: header.mode === "holders-twab" ? payout.weight / blocks : null };
}
