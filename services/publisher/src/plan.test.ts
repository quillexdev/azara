import type { DistributorState, EpochOnChain } from "@azara/chain/distributor";
import { hashPolicy, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import type { EpochStatus } from "@azara/protocol/abi";
import { describe, expect, it } from "vitest";
import { plan } from "./plan.ts";
import type { Job, PlanInput } from "./plan.ts";

const DAY = 86_400n;
const START = 1_800_000_000n;
const address = (byte: string): Address => `0x${byte.repeat(20)}`;
const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;

const policy: Policy = {
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "fixed-split",
  shares: [{ account: address("aa"), share: "1" }], periodSeconds: String(DAY), minPool: "100", minAmount: "0",
};

function epoch(status: EpochStatus, id = 7n): EpochOnChain {
  return {
    id, status, root: hash("01"), dataHash: hash("02"), policyHash: hashPolicy(policy), total: 10n,
    periodStart: START, periodEnd: START + DAY, proposedAt: START + DAY + 60n,
  };
}

function input(change: Partial<Omit<PlanInput, "state">> & { state?: Partial<DistributorState> } = {}): PlanInput {
  const { state, ...rest } = change;
  return {
    job: null, cancellation: null, policy, chainId: 46_630, safeTime: START + DAY + 10n, maxPool: 5_000n,
    ...rest,
    state: {
      address: address("d1"), asset: ZERO_ADDRESS, publisher: address("b1"), attester: address("a1"), staleAfter: 1_800n,
      available: 1_000n, nextPeriodStart: START, policyHash: hashPolicy(policy), pendingPolicy: null, last: null, ...state,
    },
  };
}

const job = (change: Partial<Job>): Job => ({ state: "building", epochId: null, periodEnd: null, lastErrorCode: null, ...change });

describe("plan", () => {
  it("builds the first epoch once the period has ended for good", () => {
    expect(plan(input({ safeTime: START + DAY - 1n }))).toEqual({ action: "wait" });
    expect(plan(input({ safeTime: START - 5n }))).toEqual({ action: "wait" });
    expect(plan(input({ safeTime: START + DAY }))).toEqual({
      action: "build", over: 1n,
      order: {
        distributor: address("d1"), epochId: 1n, policy, policyHash: hashPolicy(policy), periodStart: START, periodEnd: START + DAY, pool: 1_000n,
      },
    });
  });

  it.each(["Open", "Ended", "Closed"] as const)("builds the next epoch while the last one is %s", (status) => {
    expect(plan(input({ state: { last: epoch(status) } }))).toMatchObject({ action: "build", order: { epochId: 8n } });
  });

  it.each(["Proposed", "Review"] as const)("waits while the last epoch is %s", (status) => {
    expect(plan(input({ state: { last: epoch(status) } }))).toEqual({ action: "wait" });
  });

  it("cancels an epoch that the attester left lying", () => {
    expect(plan(input({ state: { last: epoch("Stale") } }))).toEqual({ action: "cancel", epochId: 7n });
  });

  it("pays at most the limit per epoch", () => {
    expect(plan(input({ maxPool: 400n }))).toMatchObject({ action: "build", order: { pool: 400n } });
  });

  it("lets a period run on when there is too little to pay, and looks again after the next one", () => {
    const poor = { available: 99n };
    expect(plan(input({ state: poor }))).toEqual({ action: "roll over", periodEnd: START + DAY });
    const rolled = job({ state: "rolled_over", periodEnd: START + DAY });
    // More money within the same period changes nothing any more.
    expect(plan(input({ job: rolled }))).toEqual({ action: "wait" });
    expect(plan(input({ job: rolled, safeTime: START + 3n * DAY }))).toMatchObject({
      action: "build", order: { periodStart: START, periodEnd: START + 3n * DAY },
    });
  });

  it("never pays an asset without a limit or an empty pool", () => {
    expect(plan(input({ maxPool: 0n }))).toMatchObject({ action: "roll over" });
    expect(plan(input({ state: { available: 0n }, policy: { ...policy, minPool: "0" } }))).toMatchObject({ action: "roll over" });
  });

  describe("chooses the rules as the contract does", () => {
    const next = hash("99");
    it.each([
      { effectiveAt: START, expected: next },
      { effectiveAt: START - 1n, expected: next },
      { effectiveAt: START + 1n, expected: hashPolicy(policy) },
    ])("announced for $effectiveAt", ({ effectiveAt, expected }) => {
      const found = plan(input({ state: { pendingPolicy: { policyHash: next, effectiveAt } } }));
      expect(found).toMatchObject({ action: "build", order: { policyHash: expected } });
    });
  });

  it("holds when the rules are unknown or name something else", () => {
    expect(plan(input({ policy: null }))).toMatchObject({ action: "hold", code: "POLICY_UNKNOWN" });
    expect(plan(input({ policy: { ...policy, asset: address("55") } }))).toMatchObject({ action: "hold", code: "POLICY_MISMATCH" });
    expect(plan(input({ policy: { ...policy, chainId: "4663" } }))).toMatchObject({ action: "hold", code: "POLICY_MISMATCH" });
  });

  describe("after a cancelled epoch", () => {
    const cancelled = { last: epoch("Cancelled") };

    it("waits until the indexer knows who did it", () => {
      expect(plan(input({ state: cancelled, job: job({ state: "proposed", epochId: 7 }) }))).toEqual({ action: "wait" });
    });

    it.each(["publisher", "anyone"] as const)("proposes again when it was stale and cancelled by %s", (by) => {
      expect(plan(input({ state: cancelled, cancellation: { by, rejections: 0 } }))).toMatchObject({
        action: "build", order: { epochId: 8n, periodStart: START },
      });
    });

    it("holds when the issuer did it, until they sign another try", () => {
      const byIssuer = { state: cancelled, cancellation: { by: "issuer", rejections: 0 } } as const;
      expect(plan(input({ ...byIssuer, job: job({ state: "proposed", epochId: 7 }) }))).toMatchObject({ code: "CANCELLED_BY_ISSUER" });
      expect(plan(input({ ...byIssuer, job: job({ state: "held", epochId: 7, lastErrorCode: "CANCELLED_BY_ISSUER" }) }))).toMatchObject({ code: "CANCELLED_BY_ISSUER" });
      expect(plan(input({ ...byIssuer, job: job({ epochId: 7 }) }))).toMatchObject({ action: "build", order: { epochId: 8n } });
    });

    it("does not take an earlier permission for this one", () => {
      const again = { state: { last: epoch("Cancelled", 8n) }, cancellation: { by: "issuer", rejections: 0 } } as const;
      expect(plan(input({ ...again, job: job({ epochId: 7 }) }))).toMatchObject({ code: "CANCELLED_BY_ISSUER" });
    });

    it("keeps the permission when something else gets in the way", () => {
      const byIssuer = { state: cancelled, cancellation: { by: "issuer", rejections: 0 } } as const;
      for (const waiting of [job({ state: "held", epochId: 7, lastErrorCode: "POLICY_UNKNOWN" }), job({ state: "rolled_over", epochId: 7, periodEnd: START })]) {
        expect(plan(input({ ...byIssuer, job: waiting }))).toMatchObject({ action: "build" });
      }
    });

    it("reads everything again after one rejection, and holds after the second", () => {
      const rejected = (rejections: number) => ({ state: cancelled, cancellation: { by: "attester", rejections } }) as const;
      expect(plan(input({ ...rejected(1), job: job({ state: "proposed", epochId: 7 }) }))).toEqual({ action: "read again" });
      expect(plan(input({ ...rejected(1), job: job({ epochId: 7 }) }))).toMatchObject({ action: "build", order: { epochId: 8n } });
      expect(plan(input({ ...rejected(2), job: job({ state: "proposed", epochId: 7 }) }))).toMatchObject({ code: "ATTESTER_REJECTED" });
      expect(plan(input({ ...rejected(2), job: job({ state: "held", epochId: 7, lastErrorCode: "ATTESTER_REJECTED" }) }))).toMatchObject({ code: "ATTESTER_REJECTED" });
      expect(plan(input({ ...rejected(2), job: job({ epochId: 7 }) }))).toMatchObject({ action: "build" });
    });
  });
});
