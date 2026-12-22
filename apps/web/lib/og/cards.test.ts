import type { DistributorResponse, EpochResponse } from "@azara/protocol/api";
import { expect, test } from "vitest";
import { ETH, ROSE_CHECK } from "@/test/samples.ts";
import { distributorCard, epochCard, isDrawable } from "./cards.ts";

const ADDRESS = "0x52fa00000000000000000000000000000000091c";

type Parts = { name?: string | null; symbol?: string; claimed?: string };

function distributor({ name = "Rose Garden Fees", symbol = "ETH", claimed = "12400000000000000000" }: Parts): Parameters<typeof distributorCard>[0] {
  const { token } = ROSE_CHECK;
  if (token === null) throw new Error("the sample has no token");
  const profile: DistributorResponse["profile"] = name === null ? null : { name, description: "", website: null, updatedAt: 0 };
  return {
    address: ADDRESS, profile, asset: { ...ETH, symbol }, recipients: { kind: "holders", token },
    totals: { received: claimed, claimed, waiting: "0", available: "0" },
  };
}

function epoch({ name = "Rose Garden Fees", symbol = "ETH", status = "open" }: Parts & { status?: EpochResponse["status"] }): Parameters<typeof epochCard>[0] {
  return {
    id: 7, distributor: ADDRESS, distributorName: name, asset: { ...ETH, symbol }, pool: "16800000000000000000", recipients: 1_204,
    periodEnd: 1_797_984_000, status,
  };
}

test("knows which letters the fonts have", () => {
  for (const text of ["Rose Garden", "Caf\u00e9 \u00d8resund", "\u0141\u00f3d\u017a", "0x52fa\u2026091c", "50% (fees)"]) expect(isDrawable(text)).toBe(true);
  // Greek, Chinese, an emoji, a zero-width space, a mark that turns the direction, a soft hyphen, a line break.
  for (const text of ["\u03a9", "\u73ab\u7470", "\u{1f339}", "Ro\u200bse", "\u202eesoR", "Ro\u00adse", "Ro\nse", "", "  "]) expect(isDrawable(text)).toBe(false);
});

test("shows the name, the money and the recipients of a distributor", () => {
  expect(distributorCard(distributor({}))).toEqual({
    title: "Rose Garden Fees",
    facts: [{ label: "Claimed", value: "12.4 ETH" }, { label: "Recipients", value: "Holders of ROSE" }, { label: "Address", value: "0x52fa\u2026091c" }],
  });
});

test("falls back to the address for a missing name, and for one the fonts can't write", () => {
  for (const name of [null, "\u73ab\u7470", " "]) {
    expect(distributorCard(distributor({ name })).title).toBe("Distributor 0x52fa\u2026091c");
    expect(epochCard(epoch({ name })).title).toBe("Epoch 7 of 0x52fa\u2026091c");
  }
});

test("leaves out what nobody has claimed, and money in letters the fonts don't have", () => {
  expect(distributorCard(distributor({ claimed: "0" })).facts.map(({ label }) => label)).toEqual(["Recipients", "Address"]);
  expect(distributorCard(distributor({ symbol: "\u{1f339}" })).facts.map(({ label }) => label)).toEqual(["Recipients", "Address"]);
  expect(epochCard(epoch({ symbol: "\u{1f339}" })).facts.map(({ label }) => label)).toEqual(["Recipients", "Period end"]);
});

test("shows the figures of an epoch, and says when it was cancelled", () => {
  expect(epochCard(epoch({}))).toEqual({
    title: "Epoch 7 of Rose Garden Fees",
    facts: [{ label: "Pool", value: "16.8 ETH" }, { label: "Recipients", value: "1,204" }, { label: "Period end", value: "23 Dec 2026" }],
  });
  expect(epochCard(epoch({ status: "cancelled" })).facts[2]).toEqual({ label: "Status", value: "Cancelled" });
});
