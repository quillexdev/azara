import canonicalize from "canonicalize";
import { describe, expect, test } from "vitest";
import { keccak256Hex } from "./keccak.ts";
import { canonicalizePolicy, hashPolicy, largestPayout, lowestMinAmount, parsePolicy } from "./policy.ts";
import { MAX_UINT256, ZERO_ADDRESS } from "./values.ts";

const account = (index: number) => `0x${index.toString(16).padStart(40, "0")}` as const;
const accounts = (count: number) => Array.from({ length: count }, (_, i) => account(i + 1));

const HOLDERS = {
  version: "azara-policy-1",
  chainId: "4663",
  asset: ZERO_ADDRESS,
  mode: "holders-twab",
  token: account(7),
  exclude: [account(1), account(2)],
  periodSeconds: "604800",
  minPool: "10000000000000000",
  minAmount: "1000000000000",
};
const FIXED = {
  version: "azara-policy-1",
  chainId: "46630",
  asset: account(5),
  mode: "fixed-split",
  shares: [
    { account: account(1), share: "250" },
    { account: account(2), share: "750" },
  ],
  periodSeconds: "600",
  minPool: "0",
  minAmount: "0",
};
const without = (policy: object, key: string) => Object.fromEntries(Object.entries(policy).filter(([k]) => k !== key));

describe("accepted", () => {
  test.each([
    ["holders", HOLDERS],
    ["holders without exclusions", { ...HOLDERS, exclude: [] }],
    ["holders with 200 exclusions", { ...HOLDERS, exclude: accounts(200) }],
    ["fixed split", FIXED],
    ["500 shares", { ...FIXED, shares: accounts(500).map((item) => ({ account: item, share: "1" })) }],
    ["shares that add up to exactly 256 bits", {
      ...FIXED,
      shares: [{ account: account(1), share: (MAX_UINT256 - 1n).toString() }, { account: account(2), share: "1" }],
    }],
  ])("%s", (_name, policy) => {
    expect(parsePolicy(policy)).toEqual(policy);
  });
});

describe("the lowest minimum payout", () => {
  test("leaves room for two million payouts, also when the pool doesn't divide evenly", () => {
    expect(lowestMinAmount(2n * 10n ** 18n)).toBe(10n ** 12n);
    expect(lowestMinAmount(5_000_000_000n)).toBe(2_500n);
    expect(lowestMinAmount(2_000_001n)).toBe(2n);
    expect(lowestMinAmount(1n)).toBe(1n);
  });
});

describe("the largest payout", () => {
  const split = (...shares: number[]) => ({ mode: "fixed-split" as const, shares: shares.map((share, i) => ({ account: account(i + 1), share: String(share) })) });

  test("is the largest part of the largest pool, rounded down as the formula does", () => {
    expect(largestPayout(split(1, 2), 1_000n)).toBe(666n);
    expect(largestPayout(split(5, 5), 1_000n)).toBe(500n);
    expect(largestPayout(split(7), 1_000n)).toBe(1_000n);
    expect(largestPayout(split(), 1_000n)).toBe(0n);
  });

  test("can be the whole pool for a holder", () => {
    expect(largestPayout({ mode: "holders-twab" }, 1_000n)).toBe(1_000n);
  });
});

describe("rejected", () => {
  test.each<[string, unknown]>([
    ["nothing", null],
    ["text", "{}"],
    ["another version", { ...HOLDERS, version: "azara-policy-2" }],
    ["an unknown mode", { ...HOLDERS, mode: "equal" }],
    ["an unknown field", { ...HOLDERS, note: "hello" }],
    ["a missing field", without(HOLDERS, "minAmount")],
    ["shares in a holders policy", { ...HOLDERS, shares: FIXED.shares }],
    ["a token in a fixed split", { ...FIXED, token: account(7) }],
    ["exclusions in a fixed split", { ...FIXED, exclude: [] }],
    ["an unknown field in a share", { ...FIXED, shares: [{ account: account(1), share: "1", name: "x" }] }],
    ["a checksummed address", { ...HOLDERS, token: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" }],
    ["the zero address as the token", { ...HOLDERS, token: ZERO_ADDRESS }],
    ["the zero address as a recipient", { ...FIXED, shares: [{ account: ZERO_ADDRESS, share: "1" }] }],
    ["exclusions out of order", { ...HOLDERS, exclude: [account(2), account(1)] }],
    ["a repeated exclusion", { ...HOLDERS, exclude: [account(1), account(1)] }],
    ["201 exclusions", { ...HOLDERS, exclude: accounts(201) }],
    ["no shares", { ...FIXED, shares: [] }],
    ["501 shares", { ...FIXED, shares: accounts(501).map((item) => ({ account: item, share: "1" })) }],
    ["shares out of order", { ...FIXED, shares: [...FIXED.shares].reverse() }],
    ["a share of zero", { ...FIXED, shares: [{ account: account(1), share: "0" }] }],
    ["a share that is not a number", { ...FIXED, shares: [{ account: account(1), share: "half" }] }],
    ["shares above 256 bits together", {
      ...FIXED,
      shares: [{ account: account(1), share: MAX_UINT256.toString() }, { account: account(2), share: "1" }],
    }],
    ["a number instead of text", { ...HOLDERS, minPool: 5 }],
    ["a leading zero", { ...HOLDERS, minPool: "05" }],
    ["a fraction", { ...HOLDERS, minPool: "0.5" }],
    ["a number above 256 bits", { ...HOLDERS, minPool: (MAX_UINT256 + 1n).toString() }],
    ["a period of zero", { ...HOLDERS, periodSeconds: "0" }],
    ["chain zero", { ...HOLDERS, chainId: "0" }],
  ])("%s", (_name, policy) => {
    expect(() => parsePolicy(policy)).toThrow(expect.objectContaining({ code: "POLICY_INVALID" }));
  });

  test("the message names the field", () => {
    expect(() => parsePolicy({ ...HOLDERS, minPool: "05" })).toThrow(/^minPool: must be a whole number/);
  });
});

describe("hashing", () => {
  test("follows RFC 8785", () => {
    for (const policy of [HOLDERS, FIXED]) {
      const text = canonicalizePolicy(parsePolicy(policy));
      expect(text).toBe(canonicalize(policy));
      expect(hashPolicy(parsePolicy(policy))).toBe(keccak256Hex(new TextEncoder().encode(text)));
    }
  });

  test("ignores the order of the keys and nothing else", () => {
    const reversed = Object.fromEntries(Object.entries(HOLDERS).reverse());
    expect(hashPolicy(parsePolicy(reversed))).toBe(hashPolicy(parsePolicy(HOLDERS)));
    expect(hashPolicy(parsePolicy({ ...HOLDERS, minPool: "1" }))).not.toBe(hashPolicy(parsePolicy(HOLDERS)));
  });
});
