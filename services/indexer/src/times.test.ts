import { Random } from "@azara/protocol/testing/random";
import { describe, expect, test } from "vitest";
import { timesOf } from "./times.ts";

/** Finds the times of these blocks, and notes which ones were asked for. */
async function find(blocks: readonly bigint[], timeOf: (block: bigint) => bigint) {
  const asked: bigint[] = [];
  const times = await timesOf(blocks, (block) => {
    asked.push(block);
    return Promise.resolve(timeOf(block));
  });
  return { times, asked };
}

/** A chain that can make a block every 100 ms, and does so in this many of 100 cases. */
function makeChain(random: Random, seconds: number, percent: number) {
  const times = Array.from({ length: seconds * 10 }, (_, slot) => BigInt(Math.floor(slot / 10))).filter(() => random.chance(percent));
  return { blocks: times.map((_, block) => BigInt(block)), timeOf: (block: bigint) => times[Number(block)] ?? -1n };
}

describe("the times of blocks", () => {
  test("are right, however many blocks a second has, and none is asked for twice", async () => {
    const random = new Random(4);
    for (const made of [5, 46, 95, 100]) {
      for (const listed of [1, 10, 50, 100]) {
        const { blocks, timeOf } = makeChain(random, 1 + random.below(40), made);
        const some = blocks.filter(() => random.chance(listed));
        const { times, asked } = await find(some, timeOf);
        expect(times).toEqual(new Map(some.map((block) => [block, timeOf(block)])));
        expect(new Set(asked).size).toBe(asked.length);
      }
    }
  });

  test("cost two or three requests for each second, whichever of its blocks are listed", async () => {
    const { blocks, timeOf } = makeChain(new Random(5), 60, 95);
    const uneven = blocks.filter((block) => block % 20n > 7n); // a few of one second, and then all of the next one
    for (const some of [blocks, uneven]) expect((await find(some, timeOf)).asked.length).toBeLessThan(3 * 60);
  });

  test("cost one request for each block when no two share a second, and none without a block", async () => {
    const apart = Array.from({ length: 30 }, (_, i) => BigInt(i * i * 1_000));
    expect((await find(apart, (block) => block / 10n)).asked).toHaveLength(30);
    expect((await find([], () => 0n)).asked).toEqual([]);
  });

  test("are not made up when a request fails", async () => {
    await expect(timesOf([1n, 2n, 3n], () => Promise.reject(new Error("socket hang up")))).rejects.toThrow("socket hang up");
  });
});
