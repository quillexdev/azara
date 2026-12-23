import type { DistributorResponse } from "@azara/protocol/api";
import { describe, expect, test } from "vitest";
import { isBehind, rulesSince, stoppable } from "./catch-up.ts";
import type { LatestEpoch, OnChain } from "./on-chain.ts";

const [OWNER, NEXT, PUBLISHER, ATTESTER] = [1, 2, 3, 4].map((digit) => `0x${String(digit).repeat(40)}` as const);
const [HASH, NEXT_HASH] = ["a", "b"].map((digit) => `0x${digit.repeat(64)}` as const);
if (OWNER === undefined || NEXT === undefined || PUBLISHER === undefined || ATTESTER === undefined || HASH === undefined || NEXT_HASH === undefined) {
  throw new Error("the addresses are missing");
}

const chain: OnChain = {
  owner: OWNER, pendingOwner: null, publisher: PUBLISHER, attester: ATTESTER, pendingOperators: null, policyHash: HASH, pendingPolicy: null,
  azara: { publisher: PUBLISHER, attester: ATTESTER }, nextPeriodStart: 0, latest: null,
};
const known = {
  owner: OWNER, pendingOwner: null, operators: { publisher: PUBLISHER, attester: ATTESTER, azara: true, retired: false }, pendingOperators: null, policyHash: HASH,
  pendingPolicy: null, epochCount: 0,
} as DistributorResponse;
const epoch = (changes: Partial<LatestEpoch> = {}): LatestEpoch => ({
  id: 7, status: "Review", total: 5n, periodStart: 0, periodEnd: 100, claimableAt: 200, ...changes,
});

describe("the API is behind the chain", () => {
  test.each<[string, Partial<OnChain>]>([
    ["when somebody else owns the distributor", { owner: NEXT }],
    ["when the ownership was offered", { pendingOwner: NEXT }],
    ["when rules were scheduled", { pendingPolicy: { policyHash: NEXT_HASH, effectiveAt: 1_000 } }],
    ["when rules took effect", { policyHash: NEXT_HASH }],
    ["when operators were scheduled", { pendingOperators: { publisher: NEXT, attester: ATTESTER, effectiveAt: 1_000 } }],
    ["when operators took effect", { attester: NEXT }],
    ["when there is a new epoch", { latest: epoch() }],
  ])("%s", (_name, change) => {
    expect(isBehind(known, { ...chain, ...change })).toBe(true);
  });

  test("not when both say the same, however the API puts it", () => {
    expect(isBehind(known, chain)).toBe(false);
    const change = { policyHash: NEXT_HASH, effectiveAt: 1_000 };
    const pendingPolicy = { ...change, policy: null, recipients: { kind: "unknown" } } as const;
    expect(isBehind({ ...known, pendingPolicy }, { ...chain, pendingPolicy: change })).toBe(false);
    // The same rules, scheduled once more: the delay has started again.
    expect(isBehind({ ...known, pendingPolicy }, { ...chain, pendingPolicy: { ...change, effectiveAt: 2_000 } })).toBe(true);
  });

  test("not when only this visitor's node is late", () => {
    expect(isBehind({ ...known, epochCount: 8 }, { ...chain, latest: epoch() })).toBe(false);
  });
});

test.each([
  { effectiveAt: 1_000, nextPeriodStart: 999, now: 9_000, since: null }, // an epoch has to cover the time before them first
  { effectiveAt: 1_000, nextPeriodStart: 1_000, now: 1_000, since: 1_000 },
  { effectiveAt: 1_000, nextPeriodStart: 1_500, now: 9_000, since: 1_500 },
  { effectiveAt: 1_000, nextPeriodStart: 1_500, now: 1_499, since: null }, // the first period of all is still ahead
])("rules for $effectiveAt count since $since when the next epoch starts at $nextPeriodStart and it is $now", ({ effectiveAt, nextPeriodStart, now, since }) => {
  expect(rulesSince({ ...chain, nextPeriodStart, pendingPolicy: { policyHash: NEXT_HASH, effectiveAt } }, now)).toBe(since);
  expect(rulesSince({ ...chain, nextPeriodStart }, now)).toBeNull();
});

test.each<[LatestEpoch["status"], boolean]>([
  ["Proposed", true], ["Stale", true], ["Review", true], ["Open", false], ["Ended", false], ["Cancelled", false], ["Closed", false], ["None", false],
])("an epoch with the status %s can be stopped: %s", (status, expected) => {
  const latest = epoch({ status });
  expect(stoppable({ ...chain, latest })).toBe(expected ? latest : null);
  expect(stoppable(chain)).toBeNull();
});
