import { keccak256Hex } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { describe, expect, test } from "vitest";
import { layoutBranch, VIEW } from "./geometry.ts";
import type { BranchPayout, LabelPlace, PlacedLeaf } from "./geometry.ts";

const hash = (label: string) => keccak256Hex(new TextEncoder().encode(label));
const accountOf = (index: number) => hash(`account ${index}`).slice(0, 42) as Address;

/** Payouts from the largest down, at random places of a Merkle tree with `recipients` leaves. */
function payoutsOf(seed: string, amounts: readonly bigint[], recipients = amounts.length): BranchPayout[] {
  const places = Array.from({ length: recipients }, (_, index) => index)
    .map((index) => ({ index, key: hash(`${seed} ${index}`) }))
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  return amounts.map((amount, index) => ({
    account: accountOf(index), amount: amount.toString(), treeIndex: recipients - 1 + (places[index]?.index ?? 0),
  }));
}

/** The shapes that real epochs have: equal shares, a long tail, one whale, dust next to a fortune. */
const SHAPES: [name: string, amounts: bigint[], recipients: number][] = [
  ["one recipient", [5n], 1],
  ["two", [3n, 1n], 2],
  ["three of very different size", [1_000_000n, 50n, 1n], 3],
  ["seven equal shares", Array.from({ length: 7 }, () => 10n ** 18n), 7],
  ["48 equal shares", Array.from({ length: 48 }, () => 10n ** 18n), 48],
  ["a long tail", Array.from({ length: 48 }, (_, index) => 10n ** 20n / BigInt(index + 1)), 1_204],
  ["one whale", Array.from({ length: 48 }, (_, index) => (index === 0 ? 10n ** 24n : 10n ** 18n + BigInt(48 - index))), 40_000],
  ["a fortune next to dust", [10n ** 30n, 10n ** 6n, 1n], 3],
];

/** Points along both edges of a leaf, from the same curves as LEAF_PATH. */
function outlineOf({ x, y, angle, length }: PlacedLeaf): { x: number; y: number }[] {
  const curve = (t: number, a: number, b: number, end: number, start = 0) =>
    (1 - t) ** 3 * start + 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3 * end;
  const steps = Array.from({ length: 12 }, (_, index) => index / 12);
  const turn = (angle * Math.PI) / 180;
  return [
    ...steps.map((t) => ({ x: curve(t, 0.14, 0.56, 1), y: curve(t, -0.3, -0.4, 0) })),
    ...steps.map((t) => ({ x: curve(t, 0.6, 0.2, 0, 1), y: curve(t, 0.33, 0.29, 0) })),
  ].map((point) => ({
    x: x + length * (point.x * Math.cos(turn) - point.y * Math.sin(turn)),
    y: y + length * (point.x * Math.sin(turn) + point.y * Math.cos(turn)),
  }));
}

/** From a point to the nearest place of a line with several corners. */
function distanceTo(point: { x: number; y: number }, corners: readonly { x: number; y: number }[]): number {
  return Math.min(
    ...corners.slice(1).map((b, index) => {
      const a = corners[index] ?? b;
      const along = ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / Math.max(1e-9, (b.x - a.x) ** 2 + (b.y - a.y) ** 2);
      const at = Math.min(1, Math.max(0, along));
      return Math.hypot(point.x - a.x - at * (b.x - a.x), point.y - a.y - at * (b.y - a.y));
    }),
  );
}

function isInside(point: { x: number; y: number }, polygon: readonly { x: number; y: number }[]): boolean {
  let inside = false;
  polygon.forEach((a, index) => {
    const b = polygon.at(index - 1) ?? a;
    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  });
  return inside;
}

function countOverlaps(leaves: readonly PlacedLeaf[]): number {
  const outlines = leaves.map(outlineOf);
  return outlines.filter((outline, index) =>
    outlines.some((other, otherIndex) => otherIndex !== index && outline.some((point) => isInside(point, other))),
  ).length;
}

describe.each(SHAPES)("%s", (name, amounts, recipients) => {
  const payouts = payoutsOf(name, amounts, recipients);
  const branch = layoutBranch(hash(name), payouts, recipients);

  test("every payout has one leaf, and the rest is a bud", () => {
    expect(branch.leaves.map(({ account }) => account).sort()).toEqual(payouts.map(({ account }) => account).sort());
    expect(branch.bud !== null).toBe(recipients > amounts.length);
  });

  test("areas are proportional to amounts, down to the smallest leaf that can be seen", () => {
    const longest = Math.max(...branch.leaves.map(({ length }) => length));
    const largest = amounts.reduce((most, amount) => (amount > most ? amount : most));
    for (const { account, length } of branch.leaves) {
      const { amount } = payouts.find((payout) => payout.account === account) ?? { amount: "0" };
      const expected = longest * Math.sqrt(Number(BigInt(amount)) / Number(largest));
      if (expected > 7.1) expect(Math.abs(length - expected)).toBeLessThan(0.2);
      else expect(length).toBeCloseTo(7, 0);
    }
  });

  test("everything is inside of the drawing", () => {
    for (const { x, y } of [...branch.leaves.flatMap(outlineOf), branch.base, ...(branch.bud === null ? [] : [branch.bud])]) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(VIEW.width);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(VIEW.height);
    }
  });

  test("no leaf covers another", () => {
    expect(countOverlaps(branch.leaves.filter(({ length }) => length > 7))).toBe(0);
  });
});

test("every leaf hangs on the wood, also where the stem bends", () => {
  for (const [name, amounts, recipients] of SHAPES) {
    const { stalks, spine, twigs } = layoutBranch(hash(name), payoutsOf(name, amounts, recipients), recipients);
    const pointsOf = (path: string) => [...path.matchAll(/[ML](\S+?) (\S+?)(?=[ML]|$)/g)].map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
    const lines = [spine, ...twigs.map(({ path }) => path)].map(pointsOf);
    const feet = pointsOf(stalks).filter((_, index) => index % 2 === 0);
    expect(feet).toHaveLength(amounts.length);
    for (const foot of feet) expect(Math.min(...lines.map((points) => distanceTo(foot, points)))).toBeLessThan(1);
  }
});

test("the same epoch always has the same branch, and another root another one", () => {
  const payouts = payoutsOf("same", Array.from({ length: 20 }, (_, index) => BigInt(100 - index)));
  expect(layoutBranch(hash("a"), payouts, 20)).toEqual(layoutBranch(hash("a"), payouts, 20));
  expect(layoutBranch(hash("a"), payouts, 20)).not.toEqual(layoutBranch(hash("b"), payouts, 20));
});

/** An epoch with amounts of very different size. */
function epochOf(run: number, recipients: number) {
  const drawn = Math.min(48, recipients);
  const amounts = Array.from({ length: drawn }, (_, index) => BigInt(hash(`${run} ${index}`)) >> 190n)
    .map((amount) => amount * amount + 1n)
    .sort((a, b) => (a > b ? -1 : 1));
  return { drawn, ...layoutBranch(hash(`root ${run}`), payoutsOf(`run ${run}`, amounts, recipients), recipients) };
}

test("two hundred different epochs all fit, without overlaps", () => {
  const broken = Array.from({ length: 200 }, (_, run) => {
    const { leaves, drawn } = epochOf(run, 1 + (Number.parseInt(hash(`count ${run}`).slice(2, 6), 16) % 300));
    return leaves.length !== drawn || countOverlaps(leaves.filter(({ length }) => length > 7)) > 0;
  });
  expect(broken.filter(Boolean)).toHaveLength(0);
}, 60_000); // about a second, but the machine often does a lot more at the same time

/** Whether some leaf lies below the words, in a drawing that is this many pixels wide. */
function areCovered({ x, y, anchor, shift }: LabelPlace, words: string, leaves: readonly PlacedLeaf[], pixels: number): boolean {
  const unit = VIEW.width / pixels;
  const width = 7 * words.length * unit;
  const left = x - { start: 0, middle: 0.5, end: 1 }[anchor] * width;
  const [top, bottom] = [y + (shift - 10) * unit, y + (shift + 2) * unit];
  const corners = [{ x: left, y: top }, { x: left + width, y: top }, { x: left + width, y: bottom }, { x: left, y: bottom }];
  return leaves.map(outlineOf).some((outline) => outline.some((point) => isInside(point, corners)) || corners.some((corner) => isInside(corner, outline)));
}

test("the words at the bud keep off the leaves, on a phone and on a large screen", () => {
  const recipients = 1_260;
  const places = Array.from({ length: 200 }, (_, run) => epochOf(run, recipients));
  for (const pixels of [295, 540]) {
    const covered = places.filter(({ leaves, bud }) => bud !== null && areCovered(bud.label, "+1,212 more", leaves, pixels));
    // Now and then there is no free place around the bud. Then the letters keep a gap to the leaf behind them.
    expect(covered.length).toBeLessThan(0.05 * places.length);
  }
}, 60_000);

test("two leaves from the same fork of the Merkle tree grow next to each other", () => {
  const payouts = payoutsOf("forks", Array.from({ length: 32 }, (_, index) => BigInt(1_000 - index)));
  const places = layoutBranch(hash("forks"), payouts, 32).leaves.map(
    ({ account }) => payouts.find((payout) => payout.account === account)?.treeIndex ?? 0,
  );
  const forkOf = (index: number) => (index - 1) >> 1;
  for (const [at, place] of places.entries()) {
    expect([places[at - 1], places[at + 1]].some((other) => other !== undefined && forkOf(other) === forkOf(place))).toBe(true);
  }
});

test("payouts of nothing, which the engine never makes, still give a drawing", () => {
  expect(JSON.stringify(layoutBranch(hash("zero"), payoutsOf("zero", [0n, 0n, 0n]), 3))).not.toMatch(/NaN|null,/);
});

test("a single payout is one large leaf, and none is no leaf at all", () => {
  const [leaf] = layoutBranch(hash("one"), payoutsOf("one", [1n]), 1).leaves;
  expect(leaf?.length).toBeGreaterThan(250);
  expect(layoutBranch(hash("none"), [], 0).leaves).toEqual([]);
});
