// What the image of a link says about a distributor or an epoch.
import type { Asset, DistributorResponse, EpochResponse } from "@azara/protocol/api";
import { recipientsText } from "@/components/domain/policy-text.ts";
import { amountText, countText, dayText, shortHex } from "@/lib/format.ts";

export type Card = { title: string; facts: { label: string; value: string }[] };

/** For whatever the image can't show. */
export const PROMISE: Card = { title: "Revenue payouts anyone can recompute.", facts: [] };

/**
 * The letters in both files of assets/fonts. For any other, the library that draws the image asks a
 * server of somebody else, and without an answer there is no image. Strangers choose names and symbols.
 */
const LETTERS = /^[ -~\u00a0-\u00ac\u00ae-\u017e\u2026]+$/;

export function isDrawable(text: string): boolean {
  return LETTERS.test(text) && text.trim() !== "";
}

type Distributor = Pick<DistributorResponse, "address" | "profile" | "asset" | "recipients" | "totals">;
type Epoch = Pick<EpochResponse, "id" | "distributor" | "distributorName" | "asset" | "pool" | "recipients" | "periodEnd" | "status">;

export function distributorCard({ address, profile, asset, recipients, totals }: Distributor): Card {
  const name = profile !== null && isDrawable(profile.name) ? profile.name : null;
  return cardOf(name ?? `Distributor ${shortHex(address)}`, [
    ...(totals.claimed === "0" ? [] : [{ label: "Claimed", value: moneyText(totals.claimed, asset) }]),
    { label: "Recipients", value: recipientsText(recipients) },
    ...(name === null ? [] : [{ label: "Address", value: shortHex(address) }]),
  ]);
}

export function epochCard({ id, distributor, distributorName, asset, pool, recipients, periodEnd, status }: Epoch): Card {
  const name = distributorName !== null && isDrawable(distributorName) ? distributorName : shortHex(distributor);
  return cardOf(`Epoch ${id} of ${name}`, [
    { label: "Pool", value: moneyText(pool, asset) },
    { label: "Recipients", value: countText(recipients) },
    // A network keeps the image for days, so it names no state that can still change.
    status === "cancelled" ? { label: "Status", value: "Cancelled" } : { label: "Period end", value: dayText(periodEnd) },
  ]);
}

function cardOf(title: string, facts: Card["facts"]): Card {
  return { title, facts: facts.filter(({ value }) => isDrawable(value)) };
}

function moneyText(amount: string, { decimals, symbol }: Asset): string {
  return `${amountText(amount, decimals).short} ${symbol}`;
}
