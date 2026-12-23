import type { DistributorState, EpochOnChain } from "@azara/chain/distributor";
import { hashPolicy, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import type { EpochStatus } from "@azara/protocol/abi";
import { describe, expect, it } from "vitest";
import { plan } from "./plan.ts";
import type { Cancellation, Job, PlanInput } from "./plan.ts";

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
    periodStart: START, periodEnd: START + DAY, proposedAt: START + DAY + 60n, claimableAt: 0n,
  };
}

function input(change: Partial<Omit<PlanInput, "state">> & { state?: Partial<DistributorState> } = {}): PlanInput {
  const { state, ...rest } = change;
  return {
    job: null, cancellation: null, policy, chainId: 46_630, safeTime: START + DAY + 10n, maxPool: 5_000n,
    ...rest,
    state: {
      address: address("d1"), asset: ZERO_ADDRESS, publisher: address("b1"), attester: address("a1"), reviewPeriod: 43_200n, staleAfter: 1_800n,
      available: 1_000n, nextPeriodStart: START, policyHash: hashPolicy(policy), pendingPolicy: null, last: null, ...state,
    },
  };
}

const job = (change: Partial<Job>): Job => ({ state: "building", epochId: null, periodEnd: null, lastErrorCode: null, ...change });
const holders: Policy = {
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "holders-twab", token: address("70"), exclude: [],
  periodSeconds: String(DAY), minPool: "100", minAmount: "0",
};

describe("plan", () => {
  it("builds the first epoch once the period has ended for good", () => {
    expect(plan(input({ safeTime: START + DAY - 1n }))).toEqual({ action: "wait" });
    expect(plan(input({ safeTime: START - 5n }))).toEqual({ action: "wait" });
    expect(plan(input({ safeTime: START + DAY }))).toEqual({
      action: "build", over: 1n, onlyIfTooMany: false,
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

  it("does not wait for the minimum when holders are paid and the periods may not fit into one epoch", () => {
    const poor = { available: 99n };
    const after = (days: bigint, change = {}) => plan(input({ state: poor, policy: holders, safeTime: START + days * DAY, ...change }));
    expect(after(1n)).toEqual({ action: "roll over", periodEnd: START + DAY });
    expect(after(2n)).toMatchObject({ action: "build", over: 2n, onlyIfTooMany: true, order: { pool: 99n, periodEnd: START + 2n * DAY } });
    expect(after(2n, { state: { available: 100n } })).toMatchObject({ action: "build", over: 2n, onlyIfTooMany: false });
    expect(after(2n, { state: { available: 0n } })).toMatchObject({ action: "roll over" });
    expect(after(2n, { policy })).toMatchObject({ action: "roll over" }); // a fixed split always fits
    // It is asked once per period.
    expect(after(2n, { job: job({ state: "rolled_over", periodEnd: START + 2n * DAY }) })).toEqual({ action: "wait" });
  });

  it("does not wait for the minimum of rules that others are about to replace", () => {
    const poor = (effectiveAt: bigint, available = 99n) => ({ available, pendingPolicy: { policyHash: hash("99"), effectiveAt } });
    const after = (days: bigint, state: Partial<DistributorState>, change = {}) => plan(input({ state, safeTime: START + days * DAY, ...change }));
    // The new ones only start with the third period, so the second one has to end first.
    const later = poor(START + DAY + 1n);
    expect(after(1n, later)).toEqual({ action: "roll over", periodEnd: START + DAY });
    const rolled = { job: job({ state: "rolled_over", periodEnd: START + DAY }) };
    expect(after(2n, later, rolled)).toMatchObject({
      action: "build", over: 2n, onlyIfTooMany: false, order: { policy, pool: 99n, periodStart: START, periodEnd: START + 2n * DAY },
    });
    expect(after(1n, poor(START + DAY))).toMatchObject({ action: "build", onlyIfTooMany: false, order: { pool: 99n } });
    expect(after(1n, poor(START + DAY, 0n))).toMatchObject({ action: "roll over" });
    // Once they govern the period themselves, their own minimum counts.
    expect(after(1n, poor(START))).toMatchObject({ action: "roll over" });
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

  it("ends a hold as soon as its reason is gone, also before the period is over", () => {
    const early = { safeTime: START + 1n };
    for (const lastErrorCode of ["POLICY_UNKNOWN", "POLICY_MISMATCH"]) {
      const held = job({ state: "held", lastErrorCode });
      expect(plan(input({ ...early, job: held, policy: null }))).toMatchObject({ action: "hold" });
      expect(plan(input({ ...early, job: held }))).toEqual({ action: "release" });
      expect(plan(input({ ...early, job: job({}) }))).toEqual({ action: "wait" });
    }
    // The issuer has cancelled new rules, and the ones before them have a longer period.
    const held = job({ state: "held", lastErrorCode: "CAPACITY_EXCEEDED", periodEnd: START + 3_600n });
    expect(plan(input({ safeTime: START + 3_600n, job: held }))).toEqual({ action: "release" });
    // An RPC that is a little behind is no reason to forget it.
    expect(plan(input({ safeTime: START + 3_599n, job: held }))).toEqual({ action: "wait" });
  });

  describe("after a cancelled epoch", () => {
    const cancelled = { last: epoch("Cancelled") };
    const cancelledBy = (by: Cancellation["by"], change: Partial<Cancellation> = {}): Cancellation =>
      ({ by, about: "other", forMoney: 0, rejections: 0, unexplained: 0, strange: 0, ...change });

    it("waits until the indexer knows who did it", () => {
      expect(plan(input({ state: cancelled, job: job({ state: "proposed", epochId: 7 }) }))).toEqual({ action: "wait" });
    });

    it.each(["publisher", "anyone"] as const)("proposes again when it was stale and cancelled by %s", (by) => {
      expect(plan(input({ state: cancelled, cancellation: cancelledBy(by) }))).toMatchObject({
        action: "build", order: { epochId: 8n, periodStart: START },
      });
    });

    it("holds when the issuer did it, until they sign another try", () => {
      const byIssuer = { state: cancelled, cancellation: cancelledBy("issuer") };
      expect(plan(input({ ...byIssuer, job: job({ state: "proposed", epochId: 7 }) }))).toMatchObject({ code: "CANCELLED_BY_ISSUER" });
      expect(plan(input({ ...byIssuer, job: job({ state: "held", epochId: 7, lastErrorCode: "CANCELLED_BY_ISSUER" }) }))).toMatchObject({ code: "CANCELLED_BY_ISSUER" });
      expect(plan(input({ ...byIssuer, job: job({ epochId: 7 }) }))).toMatchObject({ action: "build", order: { epochId: 8n } });
    });

    it("does not take an earlier permission for this one", () => {
      const again = { state: { last: epoch("Cancelled", 8n) }, cancellation: cancelledBy("issuer") };
      expect(plan(input({ ...again, job: job({ epochId: 7 }) }))).toMatchObject({ code: "CANCELLED_BY_ISSUER" });
    });

    it("keeps the permission when something else gets in the way", () => {
      const byIssuer = { state: cancelled, cancellation: cancelledBy("issuer") };
      for (const waiting of [job({ state: "held", epochId: 7, lastErrorCode: "POLICY_UNKNOWN" }), job({ state: "rolled_over", epochId: 7, periodEnd: START })]) {
        expect(plan(input({ ...byIssuer, job: waiting }))).toMatchObject({ action: "build" });
      }
    });

    it("tries again after one rejection, and holds after the second", () => {
      const rejected = (rejections: number, about: Cancellation["about"] = "other") =>
        ({ state: cancelled, cancellation: cancelledBy("attester", { rejections, about }) });
      const proposed = job({ state: "proposed", epochId: 7 });
      expect(plan(input({ ...rejected(1), job: proposed }))).toEqual({ action: "try again", readAgain: false, pauses: 0 });
      expect(plan(input({ ...rejected(1, "transfers"), job: proposed }))).toEqual({ action: "try again", readAgain: true, pauses: 0 });
      expect(plan(input({ ...rejected(1), job: job({ epochId: 7 }) }))).toMatchObject({ action: "build", order: { epochId: 8n } });
      expect(plan(input({ ...rejected(2), job: job({ state: "proposed", epochId: 7 }) }))).toMatchObject({ code: "ATTESTER_REJECTED" });
      expect(plan(input({ ...rejected(2), job: job({ state: "held", epochId: 7, lastErrorCode: "ATTESTER_REJECTED" }) }))).toMatchObject({ code: "ATTESTER_REJECTED" });
      expect(plan(input({ ...rejected(2), job: job({ epochId: 7 }) }))).toMatchObject({ action: "build" });
    });

    it("says so when the attester has no record of a rejection", () => {
      const by = cancelledBy("attester", { rejections: 3, unexplained: 2 });
      expect(plan(input({ state: cancelled, cancellation: by, job: job({ state: "proposed", epochId: 7 }) }))).toMatchObject({
        reason: "the attester rejected 3 proposals for this period, 2 of them without a record of its checks",
      });
    });

    it("tries again when somebody else has our key, a little later each time", () => {
      const strange = (count: number, change: Partial<Job> = {}) =>
        plan(input({ state: cancelled, cancellation: cancelledBy("publisher", { strange: count }), job: job({ state: "proposed", epochId: 7, ...change }) }));
      expect(strange(1)).toEqual({ action: "try again", readAgain: false, pauses: 0 });
      expect(strange(6)).toEqual({ action: "try again", readAgain: false, pauses: 5 });
      expect(strange(6, { state: "building" })).toMatchObject({ action: "build", order: { epochId: 8n } });
    });

    it("tries again as often as somebody forces ether into the distributor, a little later each time", () => {
      const forced = (forMoney: number, rejections = 0) =>
        plan(input({ state: cancelled, cancellation: cancelledBy("attester", { about: "money", forMoney, rejections }), job: job({ state: "proposed", epochId: 7 }) }));
      expect(forced(1)).toEqual({ action: "try again", readAgain: false, pauses: 0 });
      expect(forced(9, 1)).toEqual({ action: "try again", readAgain: false, pauses: 8 });
    });
  });
});
