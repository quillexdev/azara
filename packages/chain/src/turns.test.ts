import type { Address } from "@azara/protocol";
import { describe, expect, it } from "vitest";
import { Rounds, takeTurns } from "./turns.ts";
import type { Candidate } from "./turns.ts";

const token = (i: number): Address => `0x${i.toString(16).padStart(40, "0")}`;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const SAFE = 10_000_000n;
const near = (i: number, money = 0n): Candidate => ({ token: token(i), next: SAFE - 10n, money });
const far = (i: number, money = 0n): Candidate => ({ token: token(i), next: null, money });

/** The groups of one round, with numbers instead of tokens. */
const groupsOf = (candidates: readonly Candidate[], round = 0, apart: readonly number[] = [], safe = SAFE) =>
  takeTurns(candidates, safe, { round, apart: new Set(apart.map(token)) }).map((group) => group.map(Number));

describe("takeTurns", () => {
  it("serves every token that is almost up to date, and two of the others", () => {
    const candidates = [far(1, 5n), near(2), { ...far(3, 9n), next: 4_000_000n }, far(4, 7n), { ...near(5, 3n), next: SAFE + 1n }];
    expect([0, 1, 2].map((round) => groupsOf(candidates, round))).toEqual([
      [[5], [2], [3], [4]],
      [[5], [2], [3], [1]],
      [[5], [2], [3], [4]],
    ]);
  });

  it("starts new tokens two at a time, however young the chain is", () => {
    const candidates = range(1, 4).map((i) => far(i));
    expect(range(0, 3).map((round) => groupsOf(candidates, round, [], 90_000n))).toEqual([[[1], [2]], [[1], [3]], [[1], [4]], [[1], [2]]]);
    expect(groupsOf([{ ...near(1), next: 5n }, { ...near(2), next: 0n }, near(3)], 0, [], 90_000n)).toEqual([[1], [2], [3]]);
    expect(groupsOf([])).toEqual([]);
  });

  it("lets the tokens with little money share their queries, so that many of them cost next to nothing", () => {
    const candidates = [far(2_000), ...range(1, 1_030).map((i) => near(i, i <= 20 ? BigInt(i) : 0n))];
    expect(groupsOf(candidates)).toEqual([
      ...range(1, 20).reverse().map((i) => [i]), [2_000], range(21, 520), range(521, 1_020), range(1_021, 1_030),
    ]);
  });

  it("keeps those apart whose shared query has failed, and lets another one of them begin each time", () => {
    const candidates = range(1, 1_030).map((i) => near(i, i <= 20 ? BigInt(i) : 0n));
    const others = range(21, 1_030).filter((i) => i !== 30 && i !== 40);
    const [first, second] = [0, 1].map((round) => groupsOf(candidates, round, [5, 30, 40]).slice(20));
    expect(first).toEqual([others.slice(0, 500), others.slice(500, 1_000), others.slice(1_000), [30], [40]]);
    expect(second?.slice(3)).toEqual([[40], [30]]);
  });

  /** How often each token got the second turn, when the first one always goes to a stranger with more money. */
  function countTurns(money: readonly bigint[], rounds: number, from = 0): number[] {
    const candidates = [far(0, 1_000n), ...money.map((amount, i) => far(i + 1, amount))];
    const turns = Array.from({ length: rounds }, (_, i) => groupsOf(candidates, from + i).flat());
    expect(turns.every(([first, second]) => first === 0 && second !== undefined)).toBe(true);
    return money.map((_, i) => turns.filter(([, second]) => second === i + 1).length);
  }

  it("gives the second turn to those with money, however many others there are", () => {
    const strangers = Array.from({ length: 99 }, () => 0n);
    expect(countTurns([5n, ...strangers], 100)).toEqual([100, ...strangers.map(() => 0)]);
    expect(countTurns([0n, ...strangers], 100)).toEqual([1, ...strangers.map(() => 1)]);
  });

  it("shares the second turn in proportion, and leaves nobody waiting for long", () => {
    for (const from of [0, 12_345, 4_000_000_000]) {
      const [most = 0, some = 0, little = 0] = countTurns([600n, 300n, 100n], 1_000, from);
      expect(Math.abs(most - 600)).toBeLessThan(10);
      expect(Math.abs(some - 300)).toBeLessThan(10);
      expect(Math.abs(little - 100)).toBeLessThan(10);
      expect(countTurns([600n, 300n, 100n], 20, from)[2]).toBeGreaterThan(0);
    }
  });
});

describe("Rounds", () => {
  type Item = { address: Address; money: bigint };
  /** Lets one round work until there is only time for `count` of them. */
  function work(rounds: Rounds, items: readonly Item[], count = items.length): number[] {
    const time = new AbortController();
    const served: number[] = [];
    for (const { address } of rounds.over(items, ({ money }) => money, time.signal)) {
      served.push(Number(address));
      if (served.length === count) time.abort();
    }
    return served;
  }
  const items = range(1, 10).map((i): Item => ({ address: token(i), money: i === 7 ? 50n : BigInt(i % 3) }));

  it("gives everybody one turn, every other one by money", () => {
    expect(work(new Rounds(), items)).toEqual([7, 1, 2, 3, 5, 4, 8, 6, 10, 9]);
    expect(work(new Rounds(), [])).toEqual([]);
  });

  it("goes on behind the last one when the time was over, also when that one took all of it", () => {
    const rounds = new Rounds();
    expect(range(1, 5).map(() => work(rounds, items, 4))).toEqual([[7, 1, 2, 3], [7, 4, 2, 5], [7, 6, 2, 8], [7, 9, 2, 10], [7, 1, 2, 3]]);
    const slow = new Rounds();
    expect(range(1, 3).map(() => work(slow, items, 2)[1])).toEqual([1, 2, 3]);
  });

  it("gets to everybody, however many strangers have more", () => {
    const rounds = new Rounds();
    const many = range(1, 50).map((i): Item => ({ address: token(i), money: i === 40 ? 1n : 100n }));
    expect(range(1, 100).findIndex(() => work(rounds, many, 4).includes(40))).toBeLessThan(25);
  });
});
