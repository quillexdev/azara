import type { Address, Policy } from "@azara/protocol";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import type { TransferStore, TransferView } from "./balances.ts";
import { BlockFinder } from "./blocks.ts";
import { findSpan, findWindow, partOf } from "./snapshot.ts";

const TOKEN: Address = "0x00000000000000000000000000000000000000aa";
const DAY = 86_400n;
const START = 1_000n * DAY;
const HOLDERS: Policy = {
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "holders-twab", token: TOKEN, exclude: [],
  periodSeconds: String(DAY), minPool: "0", minAmount: "0",
};
const FIXED: Policy = {
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "fixed-split", shares: [{ account: TOKEN, share: "1" }],
  periodSeconds: String(DAY), minPool: "0", minAmount: "0",
};

/** One block per second, so a block has the number of its time. */
const safe = { number: START + 10n * DAY, timestamp: START + 10n * DAY };
const client = {
  getBlock: ({ blockNumber }: { blockNumber?: bigint }) => Promise.resolve({ number: blockNumber ?? safe.number, timestamp: blockNumber ?? safe.number }),
} as unknown as PublicClient;

/** A token with so many transfers on each day after `START`. */
function storeWith(perDay: readonly number[], { from = 0n, next = safe.number } = {}): TransferStore {
  const view: Pick<TransferView, "stored" | "count"> = {
    stored: () => Promise.resolve({ from, next }),
    count: (_, first, end) => Promise.resolve(perDay.reduce((sum, count, day) => {
      const block = START + BigInt(day) * DAY + 5n;
      return block >= first && block < end ? sum + count : sum;
    }, 0)),
  };
  return { read: (work: (view: TransferView) => Promise<unknown>) => work(view as TransferView) } as unknown as TransferStore;
}
const span = (perDay: readonly number[], over: bigint, policy: Policy = HOLDERS) =>
  findSpan({ store: storeWith(perDay), finder: new BlockFinder(client), maxTransfers: 100 }, { policy, periodStart: START, over }, safe);

describe("findSpan", () => {
  it("covers every period that is over while their transfers fit into one ledger", async () => {
    expect(await span([40, 30, 30], 3n)).toEqual({
      covered: 3n, over: 3n, periodEnd: START + 3n * DAY, window: { startBlock: START, endBlock: START + 3n * DAY },
    });
    expect(await span([100], 1n)).toMatchObject({ covered: 1n, over: 1n });
  });

  it("covers as many periods as fit when they don't", async () => {
    for (const [perDay, covered] of [[[40, 30, 31], 2n], [[100, 1, 0, 0, 0], 1n], [[1, 1, 1, 1, 1, 1, 99], 6n], [[0, 0, 0, 0, 101], 4n]] as const) {
      const found = await span(perDay, BigInt(perDay.length));
      expect(found, String(perDay)).toEqual({
        covered, over: BigInt(perDay.length), periodEnd: START + covered * DAY, window: { startBlock: START, endBlock: START + covered * DAY },
      });
    }
  });

  it("says so when not even one period fits", async () => {
    await expect(span([101], 1n)).rejects.toMatchObject({ code: "CAPACITY_EXCEEDED" });
    await expect(span([101, 0, 0], 3n)).rejects.toMatchObject({ code: "CAPACITY_EXCEEDED" });
  });

  it("never splits a fixed split, which lists no transfers", async () => {
    expect(await span([101, 500], 2n, FIXED)).toMatchObject({ covered: 2n, over: 2n });
  });

  it("waits until the transfers are read, and until the end of the period is final", async () => {
    const context = { store: storeWith([1], { next: START + DAY - 1n }), finder: new BlockFinder(client), maxTransfers: 100 };
    await expect(findSpan(context, { policy: HOLDERS, periodStart: START, over: 1n }, safe)).rejects.toMatchObject({ code: "BLOCK_NOT_FOUND" });
    await expect(findWindow(context.finder, { start: START, end: safe.timestamp + 1n }, safe)).rejects.toMatchObject({ code: "BLOCK_NOT_FOUND" });
  });
});

describe("partOf", () => {
  it("pays the same part of the funds as of the periods, but at least the minimum pool", () => {
    expect(partOf(900n, { covered: 3n, over: 3n }, 0n)).toBe(900n);
    expect(partOf(900n, { covered: 5n, over: 3n }, 0n)).toBe(900n);
    expect(partOf(1_000n, { covered: 1n, over: 3n }, 0n)).toBe(333n);
    expect(partOf(1_000n, { covered: 1n, over: 3n }, 400n)).toBe(400n);
    expect(partOf(1_000n, { covered: 1n, over: 3n }, 5_000n)).toBe(1_000n);
  });
});
