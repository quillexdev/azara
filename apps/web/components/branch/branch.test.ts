import type { EpochResponse, PayoutsResponse } from "@azara/protocol/api";
import { describe, expect, test } from "vitest";
import { branchOf, recomputeOf } from "./branch.ts";

const epoch = {
  id: 7, status: "open", recipients: 3, root: `0x${"5a".repeat(32)}`,
  asset: { address: `0x${"00".repeat(20)}`, symbol: "ETH", name: "Ether", decimals: 18 },
} as const satisfies Partial<EpochResponse>;

const payout = (digit: string, amount: string, treeIndex: number, isClaimed: boolean): PayoutsResponse["items"][number] => ({
  account: `0x${digit.repeat(40)}`, weight: "1", amount, treeIndex,
  claim: isClaimed ? { txHash: `0x${"77".repeat(32)}`, sentTo: `0x${digit.repeat(40)}`, at: 1 } : null,
});

describe("branchOf", () => {
  const branch = branchOf(epoch as unknown as EpochResponse, [
    payout("1", "900", 4, false), payout("2", "400", 2, true), payout("3", "100", 3, false),
  ]);

  test("keeps the order of the payouts and what happened to them", () => {
    expect(branch.leaves.map(({ amount, isClaimed }) => [amount, isClaimed])).toEqual([
      ["900", false], ["400", true], ["100", false],
    ]);
  });

  test("numbers the leaves from the tip to the base", () => {
    expect(branch.leaves.map(({ fromTip }) => fromTip).sort()).toEqual([0, 1, 2]);
  });
});

test.each([
  [{ stage: "parse", done: 5, of: 10 }, { leaves: 0, tree: 0, isMatch: null }],
  [{ stage: "weights", done: 10, of: 10 }, { leaves: 0, tree: 0, isMatch: null }],
  [{ stage: "leaves", done: 5, of: 10 }, { leaves: 0.5, tree: 0, isMatch: null }],
  [{ stage: "tree", done: 3, of: 4 }, { leaves: 1, tree: 0.75, isMatch: null }],
  [{ stage: "tree", done: 0, of: 0 }, { leaves: 1, tree: 1, isMatch: null }],
] as const)("recomputeOf(%j)", (progress, expected) => {
  expect(recomputeOf(progress)).toEqual(expected);
});
