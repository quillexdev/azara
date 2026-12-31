// What the image of a link says about a distributor or an epoch.
import type { Address } from "@azara/protocol";
import type { Asset, DistributorResponse, EpochResponse } from "@azara/protocol/api";
import { recipientsText } from "@/components/domain/policy-text.ts";
import { shortAddress } from "@/lib/address.ts";
import { amountText, countText, dayText } from "@/lib/format.ts";

export type Card = {
  title: string;
  /** Anybody can give a distributor any name, so its address stands below. */
  note: string | null;
  facts: { label: string; value: string }[];
};

/** For whatever the image can't show. */
export const PROMISE: Card = { title: "Revenue payouts anyone can recompute.", note: null, facts: [] };

/** What fits beside the branch, even in capitals. Only a symbol can be longer, because amounts are rounded. */
const VALUE_LENGTH = 24;

/**
 * The letters in both files of Schibsted Grotesk. For any other, the library that draws the image asks a
 * server of somebody else, and without an answer there is no image. Strangers choose names and symbols.
 */
const LETTERS = /^[ -~\u00a0-\u00ac\u00ae-\u017e\u2026]+$/;

export function isDrawable(text: string): boolean {
  return LETTERS.test(text) && text.trim() !== "";
}

type Distributor = Pick<DistributorResponse, "address" | "profile" | "asset" | "recipients" | "totals">;
type Epoch = Pick<EpochResponse, "id" | "distributor" | "distributorName" | "asset" | "pool" | "recipients" | "periodEnd" | "status">;

export function distributorCard({ address, profile, asset, recipients, totals }: Distributor): Card {
  const card = named(profile?.name ?? null, address);
  return {
    title: card.note === null ? `Distributor ${card.name}` : card.name, note: card.note,
    facts: factsOf([
      ...(totals.claimed === "0" ? [] : [{ label: "Claimed", value: moneyText(totals.claimed, asset) }]),
      { label: "Recipients", value: recipientsText(recipients) },
    ]),
  };
}

export function epochCard({ id, distributor, distributorName, asset, pool, recipients, periodEnd, status }: Epoch): Card {
  const { name, note } = named(distributorName, distributor);
  return {
    title: `Epoch ${id} of ${name}`, note,
    facts: factsOf([
      { label: "Pool", value: moneyText(pool, asset) },
      { label: "Recipients", value: countText(recipients) },
      // A network keeps the image for days, so it names no state that can still change.
      status === "cancelled" ? { label: "Status", value: "Cancelled" } : { label: "Period end", value: dayText(periodEnd) },
    ]),
  };
}

/** The address stands in for a name that is missing or that the fonts can't write. */
function named(name: string | null, address: Address): { name: string; note: string | null } {
  return name !== null && isDrawable(name) ? { name, note: shortAddress(address) } : { name: shortAddress(address), note: null };
}

function factsOf(facts: Card["facts"]): Card["facts"] {
  return facts
    .filter(({ value }) => isDrawable(value))
    .map(({ label, value }) => ({ label, value: value.length > VALUE_LENGTH ? `${value.slice(0, VALUE_LENGTH - 1)}\u2026` : value }));
}

function moneyText(amount: string, { decimals, symbol }: Asset): string {
  return `${amountText(amount, decimals).short} ${symbol}`;
}
