import { describe, expect, test } from "vitest";
import { hashLedger, readLedgerHeader, writeLedger, ZERO_ADDRESS } from "./ledger.ts";
import { loadVectors } from "./testing/index.ts";
import type { Address, HoldersLedgerInput } from "./types.ts";

const { vectors } = loadVectors();
const account = (digit: number): Address => `0x${String(digit).repeat(40)}`;
const DISTRIBUTOR: Address = "0x00000000000000000000000000000000000d1577";

/** The rows of V2 in a scrambled order, with rows that a ledger must leave out. */
const V2: HoldersLedgerInput = {
  mode: "holders-twab",
  chainId: 46630n,
  distributor: DISTRIBUTOR,
  epochId: 2n,
  policyHash: `0x${"1".repeat(64)}`,
  token: "0x00000000000000000000000000000000000070c0",
  periodStart: 1767225600n,
  periodEnd: 1767830400n,
  startBlock: 1000n,
  endBlock: 2000n,
  pool: 1000000000n,
  minAmount: 0n,
  exclude: [account(9), DISTRIBUTOR],
  opening: [
    { account: account(9), balance: 5000n },
    { account: account(6), balance: 0n },
    { account: account(2), balance: 300n },
    { account: account(1), balance: 600n },
  ],
  transfers: [
    { block: 1999n, logIndex: 0, from: account(9), to: account(5), amount: 1n },
    { block: 1500n, logIndex: 11, from: account(2), to: ZERO_ADDRESS, amount: 900n },
    { block: 1500n, logIndex: 2, from: ZERO_ADDRESS, to: account(4), amount: 400n },
    { block: 1300n, logIndex: 0, from: account(1), to: account(1), amount: 5n },
    { block: 1300n, logIndex: 1, from: account(1), to: account(2), amount: 0n },
    { block: 1250n, logIndex: 0, from: account(1), to: account(2), amount: 600n },
    { block: 1000n, logIndex: 0, from: account(9), to: account(3), amount: 100n },
  ],
};

describe("writing", () => {
  test("sorts the rows and leaves out those that change nothing", () => {
    const [expected] = vectors.filter(({ name }) => name === "V2");
    expect(new TextDecoder().decode(writeLedger(V2))).toBe(new TextDecoder().decode(expected?.ledger));
  });

  test("does not change its input", () => {
    const before = structuredClone(V2);
    writeLedger(V2);
    expect(V2).toEqual(before);
  });

  test.each<[string, Partial<HoldersLedgerInput>, string]>([
    ["a repeated address", { exclude: [account(9), account(9)] }, "BAD_ORDER"],
    ["an uppercase address", { exclude: ["0xABCDEF0000000000000000000000000000000000"] }, "BAD_ADDRESS"],
    ["a balance of the zero address", { opening: [{ account: ZERO_ADDRESS, balance: 1n }] }, "BAD_LINE"],
    ["a negative balance", { opening: [{ account: account(1), balance: -1n }] }, "BAD_NUMBER"],
    ["a transfer after the window", {
      transfers: [{ block: 2000n, logIndex: 0, from: account(1), to: account(2), amount: 1n }],
    }, "BAD_ORDER"],
    ["an empty window", { endBlock: 1000n }, "BAD_WINDOW"],
    ["an empty pool", { pool: 0n }, "ZERO_POOL"],
    ["a pool above 256 bits", { pool: 1n << 256n }, "BAD_NUMBER"],
    ["a short policy hash", { policyHash: "0x11" }, "BAD_HASH"],
  ])("rejects %s", (_name, change, code) => {
    expect(() => writeLedger({ ...V2, ...change })).toThrow(expect.objectContaining({ code }));
  });

  test("rejects a share of zero", () => {
    const { exclude: _exclude, opening: _opening, transfers: _transfers, token: _token, ...common } = V2;
    expect(() =>
      writeLedger({ ...common, mode: "fixed-split", shares: [{ account: account(1), share: 0n }] }),
    ).toThrow(expect.objectContaining({ code: "BAD_LINE" }));
  });
});

describe("reading", () => {
  test("returns the header it was written with", () => {
    const { exclude: _exclude, opening: _opening, transfers: _transfers, ...header } = V2;
    expect(readLedgerHeader(writeLedger(V2))).toEqual(header);
  });

  test("hashes the exact bytes", () => {
    for (const { ledger, result } of vectors) expect(result).toContain(`\nledger,${hashLedger(ledger)}\n`);
  });
});
