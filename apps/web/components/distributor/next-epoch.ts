// What a visitor can be told about the epoch that comes next. See docs/08 section 5.
import type { Address } from "@azara/protocol";
import type { ConfigResponse, DistributorResponse } from "@azara/protocol/api";

export type Served = { publisher: boolean; attester: boolean };
type Config = Pick<ConfigResponse, "operators"> | null;

/** Which of two operators are Azara's. Null while nobody knows Azara's own. A missing address is nobody's. */
export function runByAzara({ publisher, attester }: { publisher: Address | null; attester: Address | null }, config: Config): Served | null {
  const own = config?.operators ?? null;
  return own === null ? null : { publisher: own.publisher === publisher, attester: own.attester === attester };
}

/** The same for the operators of today. The API only says whether both of them are Azara's. */
export function servedBy({ operators }: Pick<DistributorResponse, "operators">, config: Config): Served {
  if (operators.azara) return { publisher: true, attester: true };
  return runByAzara(operators, config) ?? { publisher: false, attester: false };
}

/** What Azara does for the distributor once new operators are in effect. */
export function laterText(before: Served, { publisher, attester }: Served): string {
  if (publisher && attester) return "Azara runs both of the new ones.";
  if (publisher) return "After that Azara proposes the epochs, but somebody else confirms them.";
  if (attester) return "After that somebody else computes and proposes the epochs. Azara only confirms them.";
  return before.publisher || before.attester ? "Azara's services stop serving the distributor after that." : "Azara runs neither of the new ones.";
}

type Forecast = NonNullable<DistributorResponse["nextEpoch"]>;
type Distributor = Pick<DistributorResponse, "operators" | "maxPool" | "hold" | "nextEpoch">;

/** What Azara makes the next epoch from. Null when it makes none for now, and then something else has to be said. */
export function forecastOf({ operators, maxPool, hold, nextEpoch }: Distributor, served: Served): Forecast | null {
  return served.publisher && !operators.retired && maxPool !== "0" && hold === null ? nextEpoch : null;
}

/** Follows the end of the period that it is about. The minimum payout and excluded addresses can both be the reason. */
export const NOBODY_TO_PAY = "By these rules, nobody would have got a payout, so this period joins the next one.";

export type NextPeriod =
  /** The distributor is new, and its first period hasn't begun. */
  | { phase: "ahead"; clock: number; periods: 1 }
  | { phase: "running"; clock: number; periods: 1 }
  /** Periods are over that had too little to pay out, or nobody to pay. They join the one that is running, which ends at `clock`. */
  | { phase: "rolling"; clock: number; periods: number }
  /** Periods are over, and the epoch that covers them is on its way. */
  | { phase: "preparing"; since: number; periods: number; isLate: boolean };

/** The last block of a period has to be safe first, which usually takes less than half an hour. */
const USUAL_WAIT = 3_600;

/**
 * The API describes the periods that are over up to its last safe block, and otherwise the running
 * one. Which of them it is only shows in the time. `now` is the time on the chain.
 */
export function nextPeriod({ periodStart, periodEnd, periodsCovered, pool, belowMinimum, rolledOver }: Forecast, now: number): NextPeriod {
  if (now < periodStart) return { phase: "ahead", clock: periodStart, periods: 1 };
  if (now < periodEnd) return { phase: "running", clock: periodEnd, periods: 1 };
  const length = (periodEnd - periodStart) / periodsCovered;
  const newestEnd = periodEnd + Math.floor((now - periodEnd) / length) * length;
  const isEnough = !belowMinimum && pool !== "0";
  // Funds that came in after a period had joined the next one wait for the end of that one.
  if (isEnough && (rolledOver === null || newestEnd > periodEnd)) {
    const since = rolledOver === null ? periodEnd : newestEnd;
    return { phase: "preparing", since, periods: (since - periodStart) / length, isLate: now - since > USUAL_WAIT };
  }
  return { phase: "rolling", clock: newestEnd + length, periods: (newestEnd - periodStart) / length + 1 };
}
