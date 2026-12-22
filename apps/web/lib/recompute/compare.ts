// Compares an epoch on chain with what the visitor's browser made of a ledger. These are the values
// that `azara verify` in packages/cli compares, and the number of recipients.
import type { EpochResult, Hex, LedgerHeader } from "@azara/protocol";
import type { OnChainEpoch } from "./on-chain.ts";
import type { EpochRef } from "./target.ts";

export type Value = "hash" | "root" | "total" | "recipients" | "chain" | "distributor" | "epoch" | "policy" | "start" | "end";

export type Comparison = { value: Value; onChain: string; computed: string };

/** What the browser found out. The engine refuses some files, and then only the hash is known. */
export type Computed = { hash: Hex; header: LedgerHeader; result: EpochResult } | { hash: Hex; header: null; result: null };

/** Every value that both sides have, the most important first. */
export function compare({ distributor, id }: EpochRef, chainId: number, onChain: OnChainEpoch, computed: Computed): Comparison[] {
  const row = (value: Value, first: string | number | bigint, second: string | number | bigint): Comparison => ({
    value, onChain: String(first), computed: String(second),
  });
  const hash = row("hash", onChain.dataHash, computed.hash);
  if (computed.result === null) return [hash];
  const { header, result } = computed;
  return [
    hash,
    row("root", onChain.root, result.root),
    row("total", onChain.total, result.total),
    ...(onChain.recipients === null ? [] : [row("recipients", onChain.recipients, result.payouts.length)]),
    row("chain", chainId, header.chainId),
    row("distributor", distributor, header.distributor),
    row("epoch", id, header.epochId),
    row("policy", onChain.policyHash, header.policyHash),
    row("start", onChain.periodStart, header.periodStart),
    row("end", onChain.periodEnd, header.periodEnd),
  ];
}

export function differences(comparisons: readonly Comparison[]): Comparison[] {
  return comparisons.filter(({ onChain, computed }) => onChain !== computed);
}

/** Nothing may differ, and the engine must have accepted the file. */
export function isMatch(comparisons: readonly Comparison[], { result }: Computed): boolean {
  return result !== null && differences(comparisons).length === 0;
}
