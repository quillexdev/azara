import type { Address, FixedPolicy, HoldersPolicy } from "@azara/protocol";
import { describe, expect, test } from "vitest";
import { changedExclusions, changedShares } from "./policy-changes.ts";

const account = (digit: string): Address => `0x${digit.repeat(40)}`;
const [A, B, C, D] = [account("a"), account("b"), account("c"), account("d")];
const COMMON = { version: "azara-policy-1", chainId: "4663", asset: `0x${"0".repeat(40)}`, periodSeconds: "604800", minPool: "0", minAmount: "0" } as const;

const list = (...shares: [Address, string][]): FixedPolicy => ({ ...COMMON, mode: "fixed-split", shares: shares.map(([to, share]) => ({ account: to, share })) });
const holders = (...exclude: Address[]): HoldersPolicy => ({ ...COMMON, mode: "holders-twab", token: account("7"), exclude });

describe("the shares that new rules change", () => {
  test("are told apart, also when the list has as many addresses as before", () => {
    expect(changedShares(list([A, "60"], [B, "40"]), list([A, "40"], [B, "60"]))).toEqual([
      { account: A, before: "60%", after: "40%" },
      { account: B, before: "40%", after: "60%" },
    ]);
  });

  test("name who joins the list and who leaves it, the largest change first", () => {
    expect(changedShares(list([A, "70"], [B, "20"], [C, "10"]), list([A, "65"], [B, "20"], [D, "15"]))).toEqual([
      { account: D, before: "Not on the list", after: "15%" },
      { account: C, before: "10%", after: "Not on the list" },
      { account: A, before: "70%", after: "65%" },
    ]);
  });

  test("are measured against the sum of the list", () => {
    expect(changedShares(list([A, "1"], [B, "1"]), list([A, "2"], [B, "2"]))).toEqual([]);
    expect(changedShares(list([A, "1"], [B, "1"]), list([A, "1"], [B, "3"]))).toEqual([
      { account: A, before: "50%", after: "25%" },
      { account: B, before: "50%", after: "75%" },
    ]);
  });

  test("never look the same on both sides", () => {
    expect(changedShares(list([A, "333333"], [B, "666667"]), list([A, "333334"], [B, "666666"]))).toEqual([
      { account: A, before: "33.33%", after: "33.33%, a little more" },
      { account: B, before: "66.66%", after: "66.66%, a little less" },
    ]);
    const huge = String(2n ** 200n);
    expect(changedShares(list([A, "2"], [B, huge]), list([A, "1"], [B, huge]))).toEqual([
      { account: A, before: "<0.01%", after: "<0.01%, a little less" },
      { account: B, before: "99.99%", after: "99.99%, a little more" },
    ]);
  });

  test("are those of the whole list between holders and a list", () => {
    const shares = list([A, "1"], [B, "3"]);
    expect(changedShares(holders(A), shares)).toEqual([
      { account: B, before: "By average balance", after: "75%" },
      { account: A, before: "Excluded", after: "25%" },
    ]);
    expect(changedShares(shares, holders(A))).toEqual([
      { account: B, before: "75%", after: "By average balance" },
      { account: A, before: "25%", after: "Excluded" },
    ]);
  });

  test("don't exist between holders", () => {
    expect(changedShares(holders(), holders(A))).toEqual([]);
  });
});

describe("the excluded addresses that new rules change", () => {
  test("are named, also when there are as many as before", () => {
    expect(changedExclusions(holders(A, B), holders(B, C))).toEqual([
      { account: C, before: "Not excluded", after: "Excluded" },
      { account: A, before: "Excluded", after: "Not excluded" },
    ]);
    expect(changedExclusions(holders(A), holders(A))).toEqual([]);
  });

  test("are all of them after a fixed list, and none before one", () => {
    expect(changedExclusions(list([A, "1"]), holders(A, B)).map(({ account: left }) => left)).toEqual([A, B]);
    expect(changedExclusions(holders(A, B), list([A, "1"]))).toEqual([]);
  });
});
