import { describe, expect, it } from "vitest";
import { lastCall } from "./distributor.ts";

describe("lastCall", () => {
  it("leaves a quarter of the review period to stop an epoch, and at most an hour", () => {
    expect(lastCall({ claimableAt: 10_000n, reviewPeriod: 16n })).toBe(9_996n);
    expect(lastCall({ claimableAt: 100_000n, reviewPeriod: 14_400n })).toBe(96_400n);
    expect(lastCall({ claimableAt: 100_000n, reviewPeriod: 43_200n })).toBe(96_400n);
  });
});
