import type { FixedPolicy, HoldersPolicy } from "@azara/protocol";
import type { Asset, Recipients } from "@azara/protocol/api";
import { expect, test } from "vitest";
import { partsOf, policySentences, recipientsText } from "./policy-text.ts";

const ETH: Asset = { address: `0x${"0".repeat(40)}`, symbol: "ETH", name: "Ether", decimals: 18 };
const ROSE: Asset = { address: `0x${"a".repeat(40)}`, symbol: "ROSE", name: "Rose", decimals: 18 };
const holders: Recipients = { kind: "holders", token: ROSE };

const holdersPolicy: HoldersPolicy = {
  version: "azara-policy-1", mode: "holders-twab", chainId: "46630", asset: ETH.address, token: ROSE.address,
  periodSeconds: "604800", minPool: "0", minAmount: "10000000000000", exclude: [ETH.address, ROSE.address],
};

const fixedPolicy: FixedPolicy = {
  version: "azara-policy-1", mode: "fixed-split", chainId: "46630", asset: ETH.address, periodSeconds: "86400",
  minPool: "0", minAmount: "0", shares: [{ account: ROSE.address, share: "3" }, { account: `0x${"b".repeat(40)}`, share: "1" }],
};

test("holders share by their average balance", () => {
  expect(policySentences(holdersPolicy, holders, ETH).join(" ")).toBe(
    "Every week, holders of ROSE share the pool in proportion to their average balance. 2 addresses are excluded. Payouts under 0.00001 ETH are skipped.",
  );
});

test("rules that change nothing are left out", () => {
  const plain = { ...holdersPolicy, exclude: [], minAmount: "0" };
  expect(policySentences(plain, holders, ETH)).toHaveLength(1);
  expect(policySentences({ ...holdersPolicy, exclude: [ETH.address] }, holders, ETH)[1]).toBe("1 address is excluded.");
});

test("a fixed list splits by its shares", () => {
  expect(policySentences(fixedPolicy, { kind: "fixed", count: 2 }, ETH)).toEqual([
    "Every day, 2 addresses split the pool by fixed shares.",
  ]);
  expect(policySentences({ ...fixedPolicy, shares: fixedPolicy.shares.slice(0, 1) }, { kind: "fixed", count: 1 }, ETH)).toEqual([
    "Every day, 1 address receives the whole pool.",
  ]);
});

test("recipients have a short name", () => {
  expect(recipientsText(holders)).toBe("Holders of ROSE");
  expect(recipientsText({ kind: "fixed", count: 3 })).toBe("Fixed list");
  expect(recipientsText({ kind: "unknown" })).toBe("Rules not published");
});

test("everybody on a fixed list has a part of the pool, the largest first", () => {
  const more = [...fixedPolicy.shares, { account: `0x${"c".repeat(40)}` as const, share: "5" }];
  expect(partsOf({ shares: more })).toEqual([
    { account: `0x${"c".repeat(40)}`, part: "55.55%" },
    { account: ROSE.address, part: "33.33%" },
    { account: `0x${"b".repeat(40)}`, part: "11.11%" },
  ]);
  expect(partsOf({ shares: fixedPolicy.shares.slice(0, 1) })).toEqual([{ account: ROSE.address, part: "100%" }]);
});
