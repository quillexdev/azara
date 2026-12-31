import type { ConfigResponse, DistributorResponse } from "@azara/protocol/api";
import { nextPeriod, servedBy } from "@/components/distributor/next-epoch.ts";
import { dateText } from "@/lib/format.ts";

type Facts = Pick<DistributorResponse, "startAt" | "nextEpoch" | "hold" | "maxPool" | "operators">;

/**
 * Tells an issuer when the running period ends, because that is when the next epoch can come. Null when
 * something else comes first, when nobody knows the rules, and where Azara proposes no epochs.
 */
export function periodEndText({ startAt, nextEpoch, hold, maxPool, operators }: Facts, config: ConfigResponse | null, now: number): string | null {
  const isProposing = servedBy({ operators }, config).publisher && !operators.retired && maxPool !== "0";
  if (!isProposing || hold !== null || nextEpoch === null) return null;
  const period = nextPeriod(nextEpoch, now);
  if (period.phase === "preparing") return null;
  const isFirst = nextEpoch.periodStart === startAt && period.periods === 1;
  // Before the first period, the clock of the public page counts to its start.
  const end = period.phase === "ahead" ? nextEpoch.periodEnd : period.clock;
  return `The ${isFirst ? "first" : "running"} period ends on ${dateText(end)}.`;
}
