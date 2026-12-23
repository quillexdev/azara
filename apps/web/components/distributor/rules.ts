// Which rules the running period goes by. See docs/08 section 5.
import type { DistributorResponse } from "@azara/protocol/api";

type Rules = Pick<DistributorResponse, "policy" | "recipients">;
type Known = Rules & Pick<DistributorResponse, "pendingPolicy" | "nextEpoch" | "hold">;

/**
 * The contract writes new rules down with the first epoch that goes by them. Until then the API
 * lists them as pending, although their first period may have begun long ago. `since` is its start,
 * and null as long as the old rules count. `now` is the time on the chain.
 */
export function currentRules({ policy, recipients, pendingPolicy, nextEpoch, hold }: Known, now: number): Rules & { since: number | null } {
  const start = nextEpoch?.periodStart ?? hold?.periodStart ?? null;
  if (pendingPolicy === null || start === null || start < pendingPolicy.effectiveAt || start > now) {
    return { policy, recipients, since: null };
  }
  return { policy: pendingPolicy.policy, recipients: pendingPolicy.recipients, since: start };
}
