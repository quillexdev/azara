// The entries of the wizard in a few words each, for the summary beside every step and for the
// table of the last one.
import { readRecipient, shortAddress } from "@/lib/address.ts";
import { readAmount } from "@/lib/amount.ts";
import { amountText, bpsText, countOf, dateText, durationText, everyText } from "@/lib/format.ts";
import { readPercent, readSchedule } from "./create.ts";
import type { CreateContext, CreateEntries } from "./create.ts";
import { readRecipients, suggestPolicy } from "./policy.ts";

/** `step` is the position of the step that can change it. */
export type Fact = { step: number; label: string; text: string };

const OPEN = "Not set yet";

export function describeEntries(entries: CreateEntries, { config, check, now, wallet }: CreateContext): Fact[] {
  const asset = config.assets.find(({ address }) => address === entries.asset);
  if (asset === undefined) return [{ step: 0, label: "Payout asset", text: OPEN }];

  const { policy } = entries;
  const suggested = suggestPolicy(policy, { config, asset, check });
  const { periodSeconds, startAt, reviewPeriod, claimWindow } = readSchedule(entries, { config, asset, check, now });
  const time = (seconds: number | null) => (seconds === null ? OPEN : durationText(seconds));
  const amount = (typed: string | null, suggestion: string) => {
    const reading = readAmount(typed ?? suggestion, asset.decimals);
    return reading.amount === null ? OPEN : `${amountText(reading.amount, asset.decimals).exact} ${asset.symbol}`;
  };
  return [
    { step: 0, label: "Payout asset", text: asset.symbol },
    { step: 1, label: "Recipients", text: recipientsOf(entries, check) },
    { step: 2, label: "Period", text: oftenText(periodSeconds) },
    { step: 2, label: "First period starts", text: startAt === null ? OPEN : dateText(startAt) },
    { step: 2, label: "Minimum pool", text: amount(policy.minPool, suggested.minPool) },
    { step: 2, label: "Minimum payout", text: amount(policy.minAmount, suggested.minAmount) },
    { step: 2, label: "Review period", text: time(reviewPeriod) },
    { step: 2, label: "Claim window", text: time(claimWindow) },
    { step: 3, label: "Splitter", text: splitterOf(entries) },
    { step: 4, label: "Owner", text: ownerOf(entries.owner ?? wallet ?? "") },
  ];
}

/** `Every week` */
export function oftenText(periodSeconds: number): string {
  const text = everyText(periodSeconds);
  return `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;
}

function recipientsOf({ policy }: CreateEntries, check: CreateContext["check"]): string {
  if (policy.mode === null) return OPEN;
  if (policy.mode === "fixed-split") {
    const { shares } = readRecipients(policy.shares);
    return shares.length === 0 ? OPEN : countOf(shares.length, "address", "addresses");
  }
  const token = check?.token ?? null;
  return token === null ? "Token holders" : `Holders of ${token.symbol}`;
}

function splitterOf({ hasSplitter, sharePercent, beneficiary }: CreateEntries): string {
  if (!hasSplitter) return "None";
  const share = readPercent(sharePercent);
  if (share === null) return OPEN;
  const { address } = readRecipient(beneficiary);
  return `${bpsText(share)} for recipients, the rest for ${address === null ? "the beneficiary" : shortAddress(address)}`;
}

function ownerOf(text: string): string {
  const { address } = readRecipient(text);
  return address === null ? OPEN : shortAddress(address);
}
