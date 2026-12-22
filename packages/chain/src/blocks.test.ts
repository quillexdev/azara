import type { PublicClient } from "viem";
import { describe, expect, test } from "vitest";
import { firstBlockAtOrAfter, safeBlock } from "./blocks.ts";

/** A chain whose block times come from a function, counting every request. */
function fakeChain(height: bigint, timeOf: (block: bigint) => bigint, safe = height) {
  const requests: bigint[] = [];
  const getBlock = ({ blockNumber, blockTag }: { blockNumber?: bigint; blockTag?: string }) => {
    const number = blockNumber ?? (blockTag === "safe" ? safe : height);
    requests.push(number);
    return Promise.resolve({ number, timestamp: timeOf(number) });
  };
  return { client: { getBlock } as unknown as PublicClient, requests };
}

describe("firstBlockAtOrAfter", () => {
  // Several blocks share a second, and some seconds have no block at all.
  const times = [100n, 100n, 100n, 101n, 101n, 105n, 105n, 106n, 200n, 200n, 201n];
  const chain = () => fakeChain(BigInt(times.length - 1), (block) => times[Number(block)] ?? 0n);

  test("finds the first of several blocks in the same second", async () => {
    for (let wanted = 90n; wanted <= 201n; wanted++) {
      const expected = BigInt(times.findIndex((time) => time >= wanted));
      expect(await firstBlockAtOrAfter(chain().client, wanted)).toBe(expected);
    }
  });

  test("says so when no block is late enough", async () => {
    await expect(firstBlockAtOrAfter(chain().client, 202n)).rejects.toMatchObject({ code: "BLOCK_NOT_FOUND" });
  });

  test("needs few requests on a chain with ten blocks per second", async () => {
    const steady = fakeChain(60_000_000n, (block) => 1_700_000_000n + block / 10n);
    expect(await firstBlockAtOrAfter(steady.client, 1_703_456_789n)).toBe(34_567_890n);
    expect(steady.requests.length).toBeLessThan(40);
  });

  test("needs even fewer when a block that is a little earlier will do", async () => {
    const steady = fakeChain(60_000_000n, (block) => 1_700_000_000n + block / 10n + (block % 7n));
    const found = await firstBlockAtOrAfter(steady.client, 1_703_456_789n, { within: 600n });
    expect(found).toBeLessThanOrEqual(34_567_890n);
    expect(found).toBeGreaterThan(34_561_000n);
    expect(steady.requests.length).toBeLessThan(8);
  });

  test("stays short when the pace has changed", async () => {
    const uneven = fakeChain(60_000_000n, (block) => (block < 50_000_000n ? block / 100n : 500_000n + (block - 50_000_000n) * 2n));
    expect(await firstBlockAtOrAfter(uneven.client, 500_011n)).toBe(50_000_006n);
    expect(uneven.requests.length).toBeLessThan(60);
  });
});

describe("safeBlock", () => {
  const chain = () => fakeChain(100n, (block) => 1000n + block * 2n, 90n);

  test("uses the tag when the RPC supports it", async () => {
    expect(await safeBlock(chain().client, { kind: "tag" })).toEqual({ number: 90n, timestamp: 1180n });
  });

  test("otherwise takes the newest block that is old enough", async () => {
    expect(await safeBlock(chain().client, { kind: "age", seconds: 5n })).toEqual({ number: 97n, timestamp: 1194n });
    expect(await safeBlock(chain().client, { kind: "age", seconds: 6n })).toEqual({ number: 97n, timestamp: 1194n });
    expect(await safeBlock(chain().client, { kind: "age", seconds: 0n })).toEqual({ number: 100n, timestamp: 1200n });
  });

  test("says so when the chain is too young", async () => {
    await expect(safeBlock(chain().client, { kind: "age", seconds: 201n })).rejects.toMatchObject({
      code: "BLOCK_NOT_FOUND",
    });
  });
});
