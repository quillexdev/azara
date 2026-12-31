// What a search among the payouts of an epoch has found, in one sentence. A screen reader says it,
// because nobody who can't see the table would notice that it has changed.
import type { Address } from "@azara/protocol";
import type { EpochResponse, PayoutsResponse } from "@azara/protocol/api";
import { shortAddress } from "@/lib/address.ts";
import { amountText, countOf } from "@/lib/format.ts";
import { unopenedText } from "./timeline.ts";

type Epoch = Pick<EpochResponse, "recipients" | "asset" | "status">;

/** Without an address, somebody has emptied the field and sees all payouts again. */
export function payoutAnswer({ recipients, asset, status }: Epoch, account: Address | undefined, found: readonly Pick<PayoutsResponse["items"][number], "amount">[]): string {
  if (account === undefined) return `${countOf(recipients, "payout")}, the largest first.`;
  const [payout] = found;
  if (payout === undefined) return `${shortAddress(account)} has no payout in this epoch.`;
  // Some screen readers leave out the sign in `<0.000001`.
  const amount = amountText(payout.amount, asset.decimals).short.replace("<", "less than ");
  const unopened = unopenedText(status);
  const note = unopened === null ? "" : unopened === "Never opened" ? ", which never opened" : ", which isn't open yet";
  return `${shortAddress(account)} has a payout of ${amount} ${asset.symbol} in this epoch${note}.`;
}
