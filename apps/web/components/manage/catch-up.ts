// The API reads the chain, so it hears of a change some seconds later than the contract itself.
import type { DistributorResponse } from "@azara/protocol/api";
import type { OnChain } from "./on-chain.ts";

/** True while the API still describes the distributor as it was before a change. */
export function isBehind(distributor: DistributorResponse, chain: OnChain): boolean {
  const { owner, pendingOwner, policyHash, pendingPolicy, pendingOperators, operators, epochCount } = distributor;
  return (
    owner !== chain.owner || pendingOwner !== chain.pendingOwner || policyHash !== chain.policyHash
    || pendingPolicy?.policyHash !== chain.pendingPolicy?.policyHash || pendingPolicy?.effectiveAt !== chain.pendingPolicy?.effectiveAt
    || pendingOperators?.publisher !== chain.pendingOperators?.publisher || pendingOperators?.attester !== chain.pendingOperators?.attester
    || pendingOperators?.effectiveAt !== chain.pendingOperators?.effectiveAt
    || operators.publisher !== chain.publisher || operators.attester !== chain.attester
    || epochCount < (chain.latest?.id ?? 0)
  );
}

/** `None` stands for no epoch at all. These are the ones that haven't opened for claims yet. */
const STOPPABLE: readonly string[] = ["Proposed", "Stale", "Review"];

/** The epoch that the owner can still stop. */
export function stoppable({ latest }: OnChain) {
  return latest !== null && STOPPABLE.includes(latest.status) ? latest : null;
}

/**
 * When the first period of the scheduled rules began, or null while it hasn't. They count from then on,
 * although the contract writes them down only with the epoch of that period. `now` is the time on the chain.
 */
export function rulesSince({ pendingPolicy, nextPeriodStart }: OnChain, now: number): number | null {
  return pendingPolicy !== null && pendingPolicy.effectiveAt <= nextPeriodStart && nextPeriodStart <= now ? nextPeriodStart : null;
}
