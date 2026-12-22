import { computeEpoch, readLedgerHeader, writeLedger } from "@azara/protocol";
import type { Address, LedgerInput } from "@azara/protocol";
import { describe, expect, test } from "vitest";
import type { Computed } from "./compare.ts";
import { shareOf } from "./share.ts";

const A: Address = `0x${"0a".repeat(20)}`;
const B: Address = `0x${"0b".repeat(20)}`;
const POOL: Address = `0x${"0c".repeat(20)}`;

const common = {
  chainId: 46630n, distributor: `0x${"d1".repeat(20)}`, epochId: 1n, policyHash: `0x${"ab".repeat(32)}`,
  startBlock: 100n, endBlock: 200n, periodStart: 1_000n, periodEnd: 2_000n, pool: 1_000n, minAmount: 0n,
} as const;

function compute(input: LedgerInput): Computed {
  const ledger = writeLedger(input);
  const result = computeEpoch(ledger);
  return { hash: result.dataHash, header: readLedgerHeader(ledger), result };
}

describe("among the holders of a token", () => {
  // B buys half of what A holds after a quarter of the period.
  const computed = compute({
    ...common, mode: "holders-twab", token: `0x${"70".repeat(20)}`, exclude: [POOL],
    opening: [{ account: A, balance: 800n }, { account: POOL, balance: 5_000n }],
    transfers: [{ block: 125n, logIndex: 0, from: A, to: B, amount: 400n }],
  });

  test("an address gets its part, by what it held on average", () => {
    expect(shareOf(computed, A)).toEqual({ amount: 625n, average: 500n });
    expect(shareOf(computed, B)).toEqual({ amount: 375n, average: 300n });
  });

  test("an excluded address and a stranger get nothing", () => {
    expect(shareOf(computed, POOL)).toBeNull();
    expect(shareOf(computed, `0x${"0d".repeat(20)}`)).toBeNull();
  });
});

test("in a fixed list there is no average balance", () => {
  const computed = compute({ ...common, mode: "fixed-split", shares: [{ account: A, share: 1n }, { account: B, share: 3n }] });
  expect(shareOf(computed, B)).toEqual({ amount: 750n, average: null });
});

test("nobody gets anything out of a file that the engine refused", () => {
  expect(shareOf({ hash: `0x${"00".repeat(32)}`, header: null, result: null }, A)).toBeNull();
});
