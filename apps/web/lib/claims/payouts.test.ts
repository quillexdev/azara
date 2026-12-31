import type { Address } from "@azara/protocol";
import { describe, expect, test } from "vitest";
import {
  addClaimed, byExpiry, countDistributors, isBehind, isEnding, payoutKey, totalsOf, withClaimed, withoutTransaction,
} from "./payouts.ts";
import type { Payout, PayoutGroups } from "./payouts.ts";

const [ROSE, FERN]: [Address, Address] = [`0x${"0a".repeat(20)}`, `0x${"0b".repeat(20)}`];
const ETH = { address: `0x${"00".repeat(20)}`, symbol: "ETH", name: "Ether", decimals: 18 } as const;
const USDG = { address: `0x${"d0".repeat(20)}`, symbol: "USDG", name: "Global Dollar", decimals: 6 } as const;
const FAKE = { ...USDG, address: `0x${"d1".repeat(20)}` } as const;
const NOW = 1_800_000_000;

const payout = (changes: Partial<Payout> = {}): Payout => ({
  distributor: ROSE, distributorName: "Rose Garden", asset: ETH, epochId: 1, status: "claimable", amount: "5",
  claimableAt: NOW - 10, expiresAt: NOW + 30 * 86_400, proof: [], claim: null, ...changes,
});
const groups = (changes: Partial<PayoutGroups> = {}): PayoutGroups => ({
  claimable: [], upcoming: [], claimed: [], expired: [], ...changes,
});
const byKey = (...payouts: Payout[]) => new Map(payouts.map((item) => [payoutKey(item), item]));

describe("totals", () => {
  test("add up each asset exactly, also beyond what a number can hold", () => {
    const payouts = [payout({ amount: "9007199254740993" }), payout({ amount: "9007199254740993" }), payout({ asset: USDG, amount: "7" })];
    expect(totalsOf(payouts)).toEqual([{ asset: ETH, amount: 18_014_398_509_481_986n }, { asset: USDG, amount: 7n }]);
  });

  test("never mix two tokens that carry the same symbol", () => {
    expect(totalsOf([payout({ asset: FAKE }), payout({ asset: USDG })]).map(({ asset }) => asset)).toEqual([USDG, FAKE]);
  });

  test("of nothing are empty", () => {
    expect(totalsOf([])).toEqual([]);
  });
});

test("distributors are counted once, however many epochs they owe", () => {
  expect(countDistributors([payout(), payout({ epochId: 2 }), payout({ distributor: FERN })])).toBe(2);
});

test("a payout is ending during its last seven days", () => {
  const [week, more] = [NOW + 7 * 86_400, NOW + 7 * 86_400 + 1];
  expect([week, more, null].map((expiresAt) => isEnding(payout({ expiresAt }), NOW))).toEqual([true, false, false]);
});

test("what runs out first comes first, and the order never changes by itself", () => {
  const payouts = [payout({ epochId: 3, expiresAt: null }), payout({ epochId: 2 }), payout({ epochId: 1 }), payout({ epochId: 4, expiresAt: NOW })];
  expect(byExpiry(payouts).map(({ epochId }) => epochId)).toEqual([4, 1, 2, 3]);
  expect(byExpiry(byExpiry(payouts).reverse())).toEqual(byExpiry(payouts));
});

describe("what this visit has claimed", () => {
  const claim = { txHash: `0x${"11".repeat(32)}`, sentTo: FERN, at: NOW } as const;
  const [first, second] = [payout(), payout({ epochId: 2 })];
  const done = byKey({ ...first, status: "claimed", claim });

  test("moves to the claimed ones while the API still offers it", () => {
    const shown = withClaimed(groups({ claimable: [second, first], claimed: [payout({ epochId: 0 })] }), done);
    expect(shown.claimable).toEqual([second]);
    expect(shown.claimed.map(({ epochId, claim: by }) => [epochId, by?.txHash])).toEqual([[1, claim.txHash], [0, undefined]]);
  });

  test("appears once when the API knows it too, with what the API says", () => {
    const fromApi = { ...first, status: "claimed" as const, claim: { ...claim, at: NOW + 1 } };
    expect(withClaimed(groups({ claimed: [fromApi] }), done).claimed).toEqual([fromApi]);
  });

  test("leaves every other payout alone", () => {
    const given = groups({ claimable: [second], upcoming: [payout({ epochId: 3 })], expired: [payout({ epochId: 4 })] });
    expect(withClaimed(given, new Map())).toEqual(given);
  });

  test("keeps its transaction when a later look at the chain only tells that it is claimed", () => {
    const seen = addClaimed(done, [first, second], null);
    expect([...seen.values()].map(({ epochId, status, claim: by }) => [epochId, status, by])).toEqual([[1, "claimed", claim], [2, "claimed", null]]);
  });

  test("gets its transaction when the receipt comes after that look", () => {
    expect(addClaimed(addClaimed(new Map(), [first], null), [first], claim)).toEqual(done);
  });

  test("tells whether the API has caught up", () => {
    expect(isBehind([second, first], done)).toBe(true);
    expect(isBehind([second], done)).toBe(false);
  });
});

describe("a payout that somebody else has claimed", () => {
  const [first, second, third] = [payout(), payout({ epochId: 2 }), payout({ epochId: 3 })];
  const seen = addClaimed(new Map(), [first, second], null);

  test("is asked about when the newest claimed ones don't include it", () => {
    const fromApi = { ...first, status: "claimed" as const, claim: { txHash: `0x${"11".repeat(32)}`, sentTo: FERN, at: NOW } as const };
    expect(withoutTransaction(groups({ claimable: [third], claimed: [fromApi] }), seen).map(({ epochId }) => epochId)).toEqual([2]);
    expect(withoutTransaction(groups(), addClaimed(seen, [first, second], fromApi.claim))).toEqual([]);
  });

  test("can wait while the API still offers one of them", () => {
    expect(withoutTransaction(groups({ claimable: [second] }), seen)).toEqual([]);
  });
});
