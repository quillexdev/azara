import { describe, expect, it } from "vitest";
import { isLastBeforeNewRules, lastCall } from "./distributor.ts";

describe("lastCall", () => {
  it("leaves a quarter of the review period to stop an epoch, and at most an hour", () => {
    expect(lastCall({ claimableAt: 10_000n, reviewPeriod: 16n })).toBe(9_996n);
    expect(lastCall({ claimableAt: 100_000n, reviewPeriod: 14_400n })).toBe(96_400n);
    expect(lastCall({ claimableAt: 100_000n, reviewPeriod: 43_200n })).toBe(96_400n);
  });
});

describe("isLastBeforeNewRules", () => {
  const period = { start: 1_000n, end: 2_000n };
  it.each([
    { effectiveAt: 1_000n, expected: false }, // they already govern this period
    { effectiveAt: 1_001n, expected: true },
    { effectiveAt: 2_000n, expected: true },
    { effectiveAt: 2_001n, expected: false },
  ])("is $expected when they count from $effectiveAt", ({ effectiveAt, expected }) => {
    expect(isLastBeforeNewRules({ pendingPolicy: { policyHash: `0x${"9".repeat(64)}`, effectiveAt } }, period)).toBe(expected);
  });

  it("is false when nothing was announced", () => {
    expect(isLastBeforeNewRules({ pendingPolicy: null }, period)).toBe(false);
  });
});
