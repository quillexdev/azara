// What the attester's checks say about an epoch that it stopped.
import type { ReviewCheck } from "./schema.ts";

/** Compares the pool with everything that was there. */
const MONEY = "A8";
/** These compare the transfers with the chain. */
const TRANSFERS = ["A6", "A10"];

/**
 * What was wrong. "money" means only that there was more to pay out, which anybody can cause: ether
 * can get into a distributor without an event, right before a proposal. The next one includes it.
 */
export function faultOf(checks: readonly ReviewCheck[] | null): "money" | "transfers" | "other" {
  const failed = (checks ?? []).filter(({ passed }) => !passed).map(({ id }) => id);
  if (failed.length > 0 && failed.every((id) => id === MONEY)) return "money";
  return failed.some((id) => TRANSFERS.includes(id)) ? "transfers" : "other";
}
