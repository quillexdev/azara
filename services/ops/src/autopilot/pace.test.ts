import { describe, expect, it } from "vitest";
import limits from "../../../../contracts/limits.json" with { type: "json" };
import { sharedVariables } from "../testing/environment.ts";
import { createWallets } from "../wallets.ts";
import { paceOf } from "./pace.ts";

const HOUR = 3_600;

describe.each(["rehearsal", "staging", "production"] as const)("in %s", (appEnv) => {
  const { soak, canary } = paceOf(appEnv, null);
  const allowed = limits[appEnv];
  const periods = sharedVariables(createWallets(appEnv)).ALLOWED_PERIODS?.split(",") ?? [];

  it.each(appEnv === "production" ? [["canary", canary] as const] : [["canary", canary] as const, ["soak", soak] as const])("the contracts accept the %s", (_, timing) => {
    expect(periods).toContain(String(timing.period));
    expect(Number(timing.reviewPeriod)).toBeGreaterThanOrEqual(allowed.minReviewPeriod);
    expect(Number(timing.reviewPeriod)).toBeLessThanOrEqual(allowed.maxReviewPeriod);
    expect(Number(timing.claimWindow)).toBeGreaterThanOrEqual(allowed.minClaimWindow);
    expect(Number(timing.claimWindow)).toBeLessThanOrEqual(allowed.maxClaimWindow);
    // The first period has begun already, so nobody waits for more than the end of it and the review.
    expect(timing.headStart).toBeLessThan(timing.period);
    expect(timing.patience).toBeGreaterThan(Number(timing.headStart + timing.reviewPeriod));
  });
});

it("follows docs/12 for the first payout of production", () => {
  expect(paceOf("production", null).canary).toMatchObject({ period: 86_400n, reviewPeriod: 43_200n });
});

it("watches the public test network for 72 hours, and compares it with the chain every hour", () => {
  expect(paceOf("staging", null).soak.seconds).toBe(72 * HOUR);
  expect(paceOf("staging", null).driftMs).toBe(HOUR * 1_000);
});

it("lets only the rehearsal be faster", () => {
  expect(paceOf("rehearsal", 7).soak.seconds).toBe(7);
  expect(() => paceOf("staging", 7)).toThrow("SOAK_SECONDS is only for the rehearsal");
  expect(() => paceOf("production", 7)).toThrow("SOAK_SECONDS is only for the rehearsal");
});
