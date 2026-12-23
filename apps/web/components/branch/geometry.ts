// Lays out the payouts of one epoch as a branch with leaves. See docs/09 section 6.
//
// The area of a leaf is proportional to its payout. Leaves that are neighbours in the Merkle tree
// grow next to each other: siblings as a pair, small subtrees as one twig. The root of the epoch
// decides everything else, so an epoch always has the same branch.
//
// The server lays a branch out and hands the numbers to the browser. Two machines may round a
// sine differently, so the browser never computes a layout that the server has already rendered.
import type { Address, Hex } from "@azara/protocol";

export type BranchPayout = { account: Address; amount: string; treeIndex: number };

export type PlacedLeaf = {
  account: Address;
  /** Where the leaf is attached, in the view box. */
  x: number;
  y: number;
  /** Degrees, clockwise from the x axis. */
  angle: number;
  /** From the attachment to the tip. */
  length: number;
};

export type BranchLayout = {
  /** From the base to the tip, in the order in which the stem passes them. */
  leaves: PlacedLeaf[];
  /** The outline of the stem, thicker where it carries more leaves. */
  stem: string;
  twigs: { path: string; width: number }[];
  /** Short lines that hold the leaves. */
  stalks: string;
  /** The middle of the stem from the tip to the base, for the line that grows during a recompute. */
  spine: string;
  base: { x: number; y: number };
  /** Stands for all payouts that are too small to be drawn, with a place for the words that count them. Null when there are none. */
  bud: { x: number; y: number; angle: number; label: LabelPlace } | null;
};

export type LabelPlace = {
  x: number;
  y: number;
  /** Which part of the words stands at this point. */
  anchor: Anchor;
  /** How far below this point the words stand, in pixels of the screen. */
  shift: number;
};
type Anchor = "start" | "middle" | "end";

export const VIEW = { width: 600, height: 560 };
/** Outline of a leaf that is one unit long, attached at the origin and pointing along the x axis. */
export const LEAF_PATH = "M0 0C.14-.3.56-.4 1 0 .6.33.2.29 0 0Z";
const MIDRIB = "M0 0C.3-.02.6-.02.94 0";
export const VEINS_PATH = `${MIDRIB}M.16-.01Q.2-.12.31-.19M.38-.01Q.42-.13.54-.2M.6-.01Q.64-.09.74-.14M.2 0Q.24.11.36.18M.42 0Q.46.1.58.16M.64 0Q.68.07.78.11`;
/** For large leaves, which would look empty with so few veins. */
export const FINE_VEINS_PATH = `${MIDRIB}M.1-.01Q.13-.11.22-.17M.22-.01Q.25-.13.36-.21M.35-.01Q.39-.13.51-.21M.48-.01Q.52-.11.64-.18M.61-.01Q.65-.09.75-.14M.74-.01Q.77-.06.855-.09M.14 0Q.17.1.27.16M.27 0Q.3.11.42.18M.4 0Q.44.11.56.175M.53 0Q.57.09.68.145M.66 0Q.7.07.79.11M.78 0Q.81.04.88.065`;

export const BUD_LENGTH = 17;

/** Room for the texts at the base and at the tip. */
const MARGIN = { top: 34, side: 16, bottom: 46 };
/** The drawing is this many pixels wide on a phone, on a tablet and at most. The words keep their size. */
const WIDTHS = [295, 420, 560];
/** In pixels, with a little air around the words. Above the drawing, its sheet has room for them too. */
const WORDS = { letter: 7, above: 12, below: 5, air: 2, overTop: 12 };
/** From the best place for the words at the bud to the last one. */
const LABEL_SHIFTS = [-6, -14, -22, -30, -38, -46, -54];
const LABEL_ANCHORS: readonly { anchor: Anchor; before: number }[] = [
  { anchor: "middle", before: 0.5 }, { anchor: "start", before: 0 }, { anchor: "end", before: 1 },
];
/** So that a single leaf doesn't fill the whole drawing. */
const LONGEST_LEAF = 300;
/** The only leaves that aren't to scale. Without a size they could be neither seen nor touched. */
export const SHORTEST_LEAF = 7;

const BARE_STEM = 1;
const GAP = 0.05;
const STEP = 0.05;
/** Far more than any branch needs. It only makes sure that every search ends. */
const MOST_STEPS = 600;
const TWIG_ANGLE = 52;
const LEAF_ANGLE = 50;

type Point = { x: number; y: number };
type Circle = Point & { r: number };
type Leaf = { account: Address; length: number };
/** `foot` is where the stalk of the leaf leaves the twig. */
type Placed = Leaf & Point & { angle: number; foot: Point };
type Tree = { size: number; leaf: Leaf } | { size: number; parts: Tree[] };
/** Where a twig leaves the stem and where it ends. The end is null for a leaf that sits on the stem itself. */
type Twig = { leaves: Placed[]; from: number; to: Point | null };
type Random = () => number;
/** The line that something grows along. */
type Axis = (at: number) => Point & { angle: number };

/** Circles that cover a leaf of length one. They stand in for its outline when leaves are kept apart. */
const COVER: readonly Circle[] = [
  { x: 0.2, y: -0.01, r: 0.17 },
  { x: 0.45, y: -0.03, r: 0.27 },
  { x: 0.7, y: -0.02, r: 0.2 },
  { x: 0.88, y: 0, r: 0.1 },
];

export function layoutBranch(root: Hex, payouts: readonly BranchPayout[], recipients: number): BranchLayout {
  const random = randomFrom(root);
  const tree = growTree(measure(payouts));
  const count = tree === null ? 0 : tree.size;
  const twigs = tree === null ? [] : cut(tree, Math.max(5, Math.ceil(1.7 * Math.sqrt(count))));
  const rest = recipients - payouts.length;
  const hasBud = rest > 0;

  const spine = bendSpine(random, 2 + 1.1 * Math.sqrt(count));
  const placed: Twig[] = [];
  const taken: Circle[] = [];
  let side = random() < 0.5 ? -1 : 1;
  let end = BARE_STEM;
  twigs.forEach((part, index) => {
    // Without a bud the last twig is the tip of the branch itself.
    if (index === twigs.length - 1 && !hasBud) {
      const nodes = grow(part, { axis: (at) => pointAt(spine, at), from: end, around: taken, random });
      placed.push(...nodes.map(({ at, leaves }) => ({ leaves, from: at, to: null })));
      end = nodes.at(-1)?.at ?? end;
      return;
    }
    const angle = side * (TWIG_ANGLE + 10 * (random() - 0.5));
    const nodes = grow(part, { axis: (at) => ({ x: at, y: 0, angle: 0 }), from: 0, around: stemAcross(angle), random });
    const { at, leaves } = findRoom(end, taken, (distance) => {
      const start = pointAt(spine, distance);
      return nodes.flatMap((node) => node.leaves.map((leaf) => moveLeaf(leaf, start, start.angle + angle)));
    });
    const start = pointAt(spine, at);
    taken.push(...leaves.flatMap(cover));
    placed.push({ leaves, from: at, to: endOf(start, start.angle + angle, nodes.at(-1)?.at ?? 0) });
    side = -side;
    end = at + 2 * STEP;
  });
  return fit({ spine, end: hasBud ? clearTip(spine, end, taken) : end, placed, rest });
}

// ------------------------------------------------------------- leaves

/** The length of a leaf grows with the root of its amount, so that its area grows with the amount. */
function measure(payouts: readonly BranchPayout[]): Map<number, Leaf> {
  const largest = payouts.reduce((most, { amount }) => (BigInt(amount) > most ? BigInt(amount) : most), 1n);
  const lengths = payouts.map(({ amount }) => Math.sqrt(Number((BigInt(amount) * 10n ** 12n) / largest) / 1e12));
  const mean = Math.sqrt(lengths.reduce((sum, length) => sum + length ** 2, 0) / Math.max(1, lengths.length)) || 1;
  return new Map(
    payouts.map(({ account, treeIndex }, index) => [treeIndex, { account, length: (lengths[index] ?? 0) / mean }]),
  );
}

/** The Merkle tree with nothing but the given leaves and the forks that lead to them. */
function growTree(leaves: ReadonlyMap<number, Leaf>): Tree | null {
  const inner = new Set<number>();
  for (const index of leaves.keys()) {
    for (let at = index; at > 0; at = (at - 1) >> 1) inner.add((at - 1) >> 1);
  }
  const treeAt = (index: number): Tree | null => {
    const leaf = leaves.get(index);
    if (leaf !== undefined) return { size: 1, leaf };
    if (!inner.has(index)) return null;
    const parts = [treeAt(2 * index + 1), treeAt(2 * index + 2)].filter((part) => part !== null);
    const [only] = parts;
    if (parts.length === 1 && only !== undefined) return only;
    return { size: parts.reduce((sum, { size }) => sum + size, 0), parts };
  };
  return treeAt(0);
}

function cut(tree: Tree, most: number): Tree[] {
  if (tree.size <= most || "leaf" in tree) return [tree];
  return tree.parts.flatMap((part) => cut(part, most));
}

/** What grows at one point of a twig: two siblings, or a single leaf. */
function nodesOf(tree: Tree): Leaf[][] {
  if ("leaf" in tree) return [[tree.leaf]];
  if (tree.size === 2) return [tree.parts.flatMap((part) => ("leaf" in part ? [part.leaf] : []))];
  return tree.parts.flatMap(nodesOf);
}

type Growth = { axis: Axis; from: number; around: readonly Circle[]; random: Random };

/** Sets the leaves of a twig along its axis, each as close to the last one as they allow. */
function grow(tree: Tree, { axis, from, around, random }: Growth): { at: number; leaves: Placed[] }[] {
  const nodes = nodesOf(tree);
  const taken = [...around];
  let side = random() < 0.5 ? -1 : 1;
  let at = from;
  return nodes.map((node, index) => {
    const isEnd = index === nodes.length - 1 && node.length === 1;
    const angles = node.map((_, position) =>
      isEnd ? 8 * (random() - 0.5) : (position === 0 ? side : -side) * (LEAF_ANGLE + 14 * (random() - 0.5)),
    );
    const found = findRoom(at + 2 * STEP, taken, (distance) =>
      node.map((leaf, position) => attach(leaf, axis(distance), angles[position] ?? 0)),
    );
    at = found.at;
    taken.push(...found.leaves.flatMap(cover));
    side = -side;
    return found;
  });
}

/** Moves on in small steps until the leaves touch nothing that is already there. */
function findRoom(from: number, taken: readonly Circle[], place: (at: number) => Placed[]): { at: number; leaves: Placed[] } {
  let at = from;
  let leaves = place(at);
  for (let step = 0; step < MOST_STEPS && touches(leaves.flatMap(cover), taken); step++) {
    at += STEP;
    leaves = place(at);
  }
  return { at, leaves };
}

/** A short stalk keeps the leaf off the twig. */
function attach(leaf: Leaf, { x, y, angle }: Point & { angle: number }, turn: number): Placed {
  const foot = { x, y };
  return { ...leaf, ...endOf(foot, angle + turn, 0.05 + 0.05 * leaf.length), angle: angle + turn, foot };
}

function moveLeaf(leaf: Placed, to: Point, turn: number): Placed {
  return { ...leaf, ...move(leaf, to, turn), angle: leaf.angle + turn, foot: move(leaf.foot, to, turn) };
}

// --------------------------------------------------------------- stem

type Spine = readonly (Point & { angle: number })[];

/** A line that leaves the base upwards and bends slowly to one side. One point per STEP. */
function bendSpine(random: Random, typicalLength: number): Spine {
  const bend = (random() < 0.5 ? -1 : 1) * (22 + 20 * random());
  const points: (Point & { angle: number })[] = [];
  let point: Point = { x: 0, y: 0 };
  for (let index = 0; index < 1_200; index++) {
    const angle = -90 + bend * (Math.min(1, (index * STEP) / typicalLength) - 0.5);
    points.push({ ...point, angle });
    point = endOf(point, angle, STEP);
  }
  return points;
}

function pointAt(spine: Spine, at: number): Point & { angle: number } {
  return spine[Math.min(spine.length - 1, Math.round(at / STEP))] ?? { x: 0, y: 0, angle: -90 };
}

/** The stem in the frame of a twig that leaves it at an angle. It is thick enough to make up for the bend. */
function stemAcross(angle: number): Circle[] {
  return Array.from({ length: 80 }, (_, index) => ({ ...endOf({ x: 0, y: 0 }, -angle, (index - 30) * 0.1), r: 0.12 }));
}

/** How far the stem has to go so that the bud stands free. */
function clearTip(spine: Spine, from: number, taken: readonly Circle[]): number {
  let at = from + 0.6;
  for (let step = 0; step < MOST_STEPS && touches([{ ...pointAt(spine, at + 0.15), r: 0.3 }], taken); step++) at += STEP;
  return at;
}

// ------------------------------------------------------------ fitting

type Drawing = {
  spine: Spine;
  end: number;
  placed: Twig[];
  /** How many payouts have no leaf. */
  rest: number;
};

/** Turns, scales and moves everything so that it fills the view box. */
function fit({ spine, end, placed, rest }: Drawing): BranchLayout {
  const hasBud = rest > 0;
  const stem = spine.slice(0, Math.round(end / STEP) + 1);
  const leaves = placed.flatMap((twig) => twig.leaves);
  const longest = leaves.reduce((most, { length }) => Math.max(most, length), 0.001);
  const outline: Circle[] = [...leaves.flatMap(cover), ...stem.map(({ x, y }) => ({ x, y, r: hasBud ? 0.1 : 0 }))];
  const room = { width: VIEW.width - 2 * MARGIN.side, height: VIEW.height - MARGIN.top - MARGIN.bottom };

  const [best] = Array.from({ length: 25 }, (_, index) => index * 5 - 60)
    .map((turn) => {
      const circles = outline.map((circle) => ({ ...circle, ...move(circle, { x: 0, y: 0 }, turn) }));
      const left = Math.min(...circles.map(({ x, r }) => x - r));
      const right = Math.max(...circles.map(({ x, r }) => x + r));
      const top = Math.min(...circles.map(({ y, r }) => y - r));
      const bottom = Math.max(...circles.map(({ y, r }) => y + r));
      const scale = Math.min(room.width / (right - left), room.height / (bottom - top), LONGEST_LEAF / longest);
      const width = (right - left) * scale;
      const height = (bottom - top) * scale;
      return {
        turn, scale,
        dx: MARGIN.side + (room.width - width) / 2 - left * scale,
        dy: MARGIN.top + (room.height - height) / 2 - top * scale,
      };
    })
    // An upright branch wins unless leaning lets it grow by a good deal.
    .sort((a, b) => b.scale - 0.004 * b.scale * Math.abs(b.turn) - (a.scale - 0.004 * a.scale * Math.abs(a.turn)));
  const { turn, scale, dx, dy } = best ?? { turn: 0, scale: 1, dx: 0, dy: 0 };
  const place = (point: Point): Point => {
    const { x, y } = move(point, { x: 0, y: 0 }, turn);
    return { x: x * scale + dx, y: y * scale + dy };
  };

  const middle = stem.map((point) => ({ ...place(point), angle: point.angle + turn }));
  const tip = middle.at(-1) ?? { x: 0, y: 0, angle: -90 };
  const base = middle[0] ?? tip;
  const drawn = leaves.map((leaf) => ({
    account: leaf.account, x: round(place(leaf).x), y: round(place(leaf).y), angle: round(leaf.angle + turn),
    length: round(Math.max(SHORTEST_LEAF, leaf.length * scale)),
  }));
  return {
    leaves: drawn,
    stem: taper(middle, placed, scale),
    twigs: placed.flatMap(({ from, to, leaves: own }) =>
      to === null ? [] : [{ path: line([place(pointAt(spine, from)), place(to)]), width: round(2 * thickness(own, scale)) }],
    ),
    stalks: leaves.map((leaf) => line([place(leaf.foot), place(leaf)])).join(""),
    spine: line(middle.filter((_, index) => index % 4 === 0 || index === middle.length - 1).toReversed()),
    base: { x: round(base.x), y: round(base.y) },
    bud: hasBud ? { x: round(tip.x), y: round(tip.y), angle: round(tip.angle), label: placeLabel(endOf(tip, tip.angle, BUD_LENGTH), drawn, rest) } : null,
  };
}

/** Finds the place at the bud where the words cover the fewest leaves, on small and large screens. Nearly always it is none. */
function placeLabel({ x, y }: Point, leaves: readonly PlacedLeaf[], rest: number): LabelPlace {
  const circles = leaves.flatMap(cover);
  const width = WORDS.letter * `+${rest.toLocaleString("en")} more`.length;
  const countCovered = (before: number, shift: number) =>
    WIDTHS.reduce((sum, pixels) => {
      const unit = VIEW.width / pixels;
      const left = x - (before * width + WORDS.air) * unit;
      const right = left + (width + 2 * WORDS.air) * unit;
      const [top, bottom] = [y + (shift - WORDS.above) * unit, y + (shift + WORDS.below) * unit];
      if (left < 0 || right > VIEW.width || top < -WORDS.overTop * unit) return Infinity;
      return sum + circles.filter((leaf) => Math.hypot(leaf.x - clamp(leaf.x, left, right), leaf.y - clamp(leaf.y, top, bottom)) < leaf.r).length;
    }, 0);

  let best = { anchor: anchorAt(x), shift: LABEL_SHIFTS[0] ?? 0, covered: Infinity };
  for (const shift of LABEL_SHIFTS) {
    for (const { anchor, before } of LABEL_ANCHORS) {
      const covered = countCovered(before, shift);
      if (covered < best.covered) best = { anchor, shift, covered };
    }
  }
  return { x: round(x), y: round(y), anchor: best.anchor, shift: best.shift };
}

/** Words near an edge of the drawing grow away from it. */
export function anchorAt(x: number): Anchor {
  const part = x / VIEW.width;
  return part < 0.2 ? "start" : part > 0.8 ? "end" : "middle";
}

/** Half the width of wood. Like in a real plant, its cross-section follows the leaves it carries. */
function thickness(leaves: readonly Leaf[], scale: number): number {
  return 0.7 + 0.007 * scale * Math.sqrt(leaves.reduce((sum, { length }) => sum + length ** 2, 0));
}

/** The outline of the stem. Each point has the mean of its neighbourhood, so that it gets thinner bit by bit. */
function taper(middle: readonly (Point & { angle: number })[], placed: readonly Twig[], scale: number): string {
  const points = middle.filter((_, index) => index % 4 === 0 || index === middle.length - 1);
  const carried = (index: number) =>
    thickness(placed.flatMap(({ from, leaves }) => (from >= index * 4 * STEP ? leaves : [])), scale);
  const halfWidth = (index: number) => [-2, -1, 0, 1, 2].reduce((sum, shift) => sum + carried(index + shift) / 5, 0);
  const edge = (sign: 1 | -1) => points.map((point, index) => endOf(point, point.angle + sign * 90, halfWidth(index)));
  return `${line([...edge(1), ...edge(-1).toReversed()])}Z`;
}

function line(points: readonly Point[]): string {
  return points.map(({ x, y }, index) => `${index === 0 ? "M" : "L"}${round(x)} ${round(y)}`).join("");
}

// ------------------------------------------------------------ helpers

function cover({ x, y, angle, length }: Pick<PlacedLeaf, "x" | "y" | "angle" | "length">): Circle[] {
  return COVER.map((circle) => ({ ...move({ x: circle.x * length, y: circle.y * length }, { x, y }, angle), r: circle.r * length }));
}

function touches(some: readonly Circle[], others: readonly Circle[]): boolean {
  return some.some((a) => others.some((b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 < (a.r + b.r + GAP) ** 2));
}

/** Turns a point around the origin and then moves it. */
function move({ x, y }: Point, to: Point, turn: number): Point {
  const [sin, cos] = [Math.sin((turn * Math.PI) / 180), Math.cos((turn * Math.PI) / 180)];
  return { x: to.x + x * cos - y * sin, y: to.y + x * sin + y * cos };
}

function endOf(start: Point, angle: number, distance: number): Point {
  return move({ x: distance, y: 0 }, start, angle);
}

function clamp(value: number, from: number, to: number): number {
  return Math.min(to, Math.max(from, value));
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

/** The same numbers between 0 and 1 for the same root, on every machine. */
function randomFrom(root: Hex): Random {
  let state = Number.parseInt(root.slice(2, 10), 16) || 1;
  return () => {
    // xorshift32
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}
