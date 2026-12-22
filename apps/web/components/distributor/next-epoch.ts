// What a visitor can be told about the epoch that comes next. See docs/08 section 5.
import type { ConfigResponse, DistributorResponse } from "@azara/protocol/api";

export type Served = { publisher: boolean; attester: boolean };

/** Which of the two operators are Azara's. The API only says whether both of them are. */
export function servedBy({ operators }: Pick<DistributorResponse, "operators">, config: Pick<ConfigResponse, "operators"> | null): Served {
  const own = config?.operators ?? null;
  return {
    publisher: operators.azara || own?.publisher === operators.publisher,
    attester: operators.azara || own?.attester === operators.attester,
  };
}

type Forecast = NonNullable<DistributorResponse["nextEpoch"]>;

export type NextPeriod =
  /** The distributor is new, and its first period hasn't begun. */
  | { phase: "ahead"; clock: number; periods: 1 }
  | { phase: "running"; clock: number; periods: 1 }
  /** Periods are over, but there isn't enough to pay. They join the one that is running, which ends at `clock`. */
  | { phase: "rolling"; clock: number; periods: number }
  /** Periods are over, and the epoch that covers them is on its way. */
  | { phase: "preparing"; since: number; periods: number; isLate: boolean };

/** The last block of a period has to be safe first, which usually takes less than half an hour. */
const USUAL_WAIT = 3_600;

/**
 * The API describes the periods that are over up to its last safe block, and otherwise the running
 * one. Which of them it is only shows in the time. `now` is the time on the chain.
 */
export function nextPeriod({ periodStart, periodEnd, periodsCovered, pool, belowMinimum }: Forecast, now: number): NextPeriod {
  if (now < periodStart) return { phase: "ahead", clock: periodStart, periods: 1 };
  if (now < periodEnd) return { phase: "running", clock: periodEnd, periods: 1 };
  if (!belowMinimum && pool !== "0") {
    return { phase: "preparing", since: periodEnd, periods: periodsCovered, isLate: now - periodEnd > USUAL_WAIT };
  }
  const length = (periodEnd - periodStart) / periodsCovered;
  const joined = Math.floor((now - periodEnd) / length) + 1;
  return { phase: "rolling", clock: periodEnd + joined * length, periods: periodsCovered + joined };
}
