// Finds the transactions in which somebody else has claimed payouts. The API only sends the newest claimed ones by
// itself, so this asks about each payout. A page loads it once there is something to ask.
import type { Address } from "@azara/protocol";
import { api } from "@/lib/api.ts";
import { payoutKey } from "./payouts.ts";
import type { Payout } from "./payouts.ts";

/** Every ten seconds, and together with what the page asks anyway, this stays below what the API allows one visitor. */
const ASKED_AT_ONCE = 10;

type Question = {
  account: Address;
  payouts: readonly Payout[];
  /** How often each payout was asked about, by its key. Counted here. */
  asked: Map<string, number>;
  onFound: (payout: Payout, claim: NonNullable<Payout["claim"]>) => void;
  signal: AbortSignal;
};

/** Asks about the payouts that were asked about least, so one without an answer holds up no other. */
export async function askForClaims({ account, payouts, asked, onFound, signal }: Question): Promise<void> {
  const timesOf = (payout: Payout) => asked.get(payoutKey(payout)) ?? 0;
  const next = [...payouts].sort((a, b) => timesOf(a) - timesOf(b)).slice(0, ASKED_AT_ONCE);
  await Promise.all(next.map(async (payout) => {
    asked.set(payoutKey(payout), timesOf(payout) + 1);
    const { items } = await api.payouts(payout.distributor, payout.epochId, { account }, { signal, cache: "no-store" });
    const claim = items[0]?.claim ?? null;
    if (claim !== null) onFound(payout, claim);
  }));
}
