// Whether the API still answers this page. A single silence says nothing about the services, so the
// last answer stays on the page, and the page says how old it is.

/** Long enough for several rounds of asking, each with three tries. */
const LOST_AFTER_MS = 120_000;

export type Contact =
  /** Nobody has answered yet, and nobody has failed to. */
  | "loading"
  | "ok"
  /** The last round got no answer. What the page shows is still young enough. */
  | "late"
  /** Nobody can say any more how the services are. */
  | "lost"
  /** There has never been an answer. */
  | "none"
  /** This device has no network, so nobody was asked. */
  | "offline";

type Rounds = {
  /** In milliseconds, and 0 before the first answer. */
  dataUpdatedAt: number;
  errorUpdatedAt: number;
  /** Counts every round without an answer. */
  errorUpdateCount: number;
  /** Whether the last round had no answer. */
  isError: boolean;
  /** Whether the next round waits for the network of this device. */
  isPaused: boolean;
};

export function contactOf({ dataUpdatedAt, errorUpdatedAt, errorUpdateCount, isError, isPaused }: Rounds): Contact {
  if (isPaused) return "offline";
  if (dataUpdatedAt === 0) return errorUpdateCount === 0 ? "loading" : "none";
  if (!isError) return "ok";
  return errorUpdatedAt - dataUpdatedAt < LOST_AFTER_MS ? "late" : "lost";
}
