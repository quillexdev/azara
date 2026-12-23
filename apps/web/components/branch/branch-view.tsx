"use client";

import type { Address } from "@azara/protocol";
import { useEffect, useState } from "react";
import { Amount } from "@/components/ui/amount.tsx";
import { LeafGlyph } from "@/components/ui/leaf-glyph.tsx";
import type { GlyphKind } from "@/components/ui/leaf-glyph.tsx";
import { shortAddress } from "@/lib/address.ts";
import { cx } from "@/lib/classes.ts";
import { amountText, countOf, countText, shortHex } from "@/lib/format.ts";
import type { Branch, BranchLeaf, Recompute } from "./branch.ts";
import { anchorAt, FINE_VEINS_PATH, LEAF_PATH, SHORTEST_LEAF, VEINS_PATH, VIEW } from "./geometry.ts";
import type { LabelPlace } from "./geometry.ts";

type Props = {
  /** From `branchOf`, made on the server. */
  branch: Branch;
  /** Marks the payout of this address, if it has one. */
  visitor?: Address | null;
  /** Only while somebody recomputes the epoch, and for the result. */
  recompute?: Recompute | null;
};

type Look = "claimed" | "unclaimed" | "yours" | "computed" | "pending" | "wrong";

const LOOKS: Record<Look, { leaf: string; veins: string }> = {
  claimed: { leaf: "fill-leaf stroke-leaf", veins: "stroke-surface" },
  unclaimed: { leaf: "fill-transparent stroke-leaf", veins: "stroke-leaf" },
  yours: { leaf: "fill-blossom stroke-ink", veins: "stroke-on-blossom" },
  computed: { leaf: "fill-leaf stroke-leaf", veins: "stroke-surface" },
  pending: { leaf: "fill-transparent stroke-line-strong", veins: "stroke-line-strong" },
  wrong: { leaf: "fill-transparent stroke-danger", veins: "stroke-danger" },
};

/** Shorter leaves have no veins, and get a larger area for the pointer. Both in units of the view box. */
const VEINS_FROM = 36;
const FINE_VEINS_FROM = 110;
const EASY_TO_HIT = 24;

/** Whatever stands below the drawing lies in the same cell of a grid. */
const CAPTION = "col-start-1 row-start-1 flex flex-wrap content-start items-center gap-x-4";

/**
 * The epoch as a branch: one leaf for each of the largest payouts, with an area as large as its
 * amount. A page that shows it also has the table of payouts, which holds the same data as text.
 */
export function BranchView({ branch, visitor = null, recompute = null }: Props) {
  const { leaves, asset } = branch;
  const [pointed, setPointed] = useState<Address | null>(null);
  const { progress, isMatch } = useDrawnProgress(recompute);
  if (leaves.length === 0) return null;

  const lookAtRest = ({ account, isClaimed }: BranchLeaf): Look => {
    if (isClaimed) return "claimed";
    return account === visitor && branch.status === "open" ? "yours" : "unclaimed";
  };
  const lookOf = (leaf: BranchLeaf): Look => {
    if (isMatch === false) return "wrong";
    if (recompute !== null) return progress * leaves.length > leaf.fromTip ? "computed" : "pending";
    return lookAtRest(leaf);
  };
  const only = leaves.length === 1 ? leaves[0] : undefined;
  const detail = leaves.find(({ account }) => account === pointed) ?? only;
  const isAtRest = detail === undefined && recompute === null;
  const hasTiniest = leaves.some(({ length }) => length <= SHORTEST_LEAF);

  return (
    <figure className="grid gap-4">
      <div className="relative rounded-control outline-offset-2 outline-leaf has-focus-visible:outline-2">
        <svg
          aria-label={summaryOf(branch)}
          className="aspect-15/14 w-full overflow-visible"
          onPointerLeave={(event) => {
            // A finger leaves as soon as it is lifted, but what it touched should stay readable.
            if (event.pointerType === "mouse") setPointed(null);
          }}
          role="img"
        >
          <svg viewBox={`0 0 ${VIEW.width} ${VIEW.height}`}>
            <rect
              className="fill-transparent"
              height={VIEW.height}
              onPointerDown={() => {
                setPointed(null);
              }}
              width={VIEW.width}
            />
            <Wood branch={branch} isMatch={isMatch} progress={recompute === null ? null : progress} />
            {leaves.map((leaf) => (
              <Leaf
                isPointed={leaf.account === pointed}
                key={leaf.account}
                leaf={leaf}
                look={lookOf(leaf)}
                onPoint={() => {
                  setPointed(leaf.account);
                }}
              />
            ))}
          </svg>
          <Label at={{ ...branch.base, anchor: anchorAt(branch.base.x), shift: 22 }} isMono>
            {shortHex(branch.root)}
          </Label>
          {branch.bud !== null && <Label at={branch.bud.label}>{`+${countText(branch.recipients - leaves.length)} more`}</Label>}
        </svg>
        {/* The keyboard walks through the leaves with this slider, which only shows its effect. */}
        <input
          aria-label="Payouts, largest first"
          aria-valuetext={detail === undefined ? "None selected" : describe(detail, branch)}
          className="pointer-events-none absolute inset-0 opacity-0"
          max={leaves.length}
          min={1}
          onBlur={() => {
            setPointed(null);
          }}
          onChange={(event) => {
            setPointed(leaves[Number(event.target.value) - 1]?.account ?? null);
          }}
          onFocus={() => {
            setPointed((current) => current ?? leaves[0]?.account ?? null);
          }}
          type="range"
          value={Math.max(0, leaves.findIndex(({ account }) => account === detail?.account)) + 1}
        />
      </div>
      <figcaption className="grid text-15 text-muted">
        {/* It keeps its room while other words take its place, so nothing below the drawing moves. */}
        {only === undefined && <Legend hasTiniest={hasTiniest} isHidden={!isAtRest} looks={new Set(leaves.map(lookAtRest))} />}
        {detail !== undefined && (
          <p className={CAPTION}>
            <span className="font-mono text-ink">{shortAddress(detail.account)}</span>
            <Amount asset={asset} className="font-medium text-ink" isCompact value={detail.amount} />
            <span>{statusOf(detail, branch)}</span>
          </p>
        )}
        {detail === undefined && recompute !== null && <Legend hasTiniest={hasTiniest} looks={new Set(leaves.map(lookOf))} />}
      </figcaption>
    </figure>
  );
}

// ------------------------------------------------------------ drawing

function Leaf({ leaf, look, isPointed, onPoint }: { leaf: BranchLeaf; look: Look; isPointed: boolean; onPoint: () => void }) {
  const { x, y, angle, length } = leaf;
  const { leaf: style, veins } = LOOKS[look];
  return (
    <g onPointerDown={onPoint} onPointerEnter={onPoint} transform={`translate(${x} ${y}) rotate(${angle}) scale(${length})`}>
      {length < EASY_TO_HIT && <circle className="fill-transparent" cx={0.5} r={EASY_TO_HIT / 2 / length} />}
      <path
        className={cx("transition-colors [vector-effect:non-scaling-stroke]", style, isPointed && "stroke-ink")}
        d={LEAF_PATH}
        strokeWidth={isPointed ? 3 : 1.25}
      />
      {length >= VEINS_FROM && (
        <path
          className={cx("fill-none opacity-50 transition-colors [vector-effect:non-scaling-stroke]", veins)}
          d={length >= FINE_VEINS_FROM ? FINE_VEINS_PATH : VEINS_PATH}
          strokeWidth={1}
        />
      )}
    </g>
  );
}

/** The bud stands for the payouts that have no leaf of their own. It is as long as BUD_LENGTH says. */
const BUD_PATH = "M0 3C6 3 12-1 17 0 13 5 6 8 0 3ZM0-3C6-3 12 1 17 0 13-5 6-8 0-3Z";

/** Where the line of a recompute stops when the root doesn't match: just above the base. */
const SHORT_OF_BASE = 0.93;

function Wood({ branch, progress, isMatch }: { branch: Branch; progress: number | null; isMatch: boolean | null }) {
  const { stem, twigs, stalks, spine, bud } = branch;
  const isTreeBuilt = progress !== null && progress > 1;
  const wood = isMatch === false ? "danger" : isTreeBuilt ? "leaf" : progress === null ? "muted" : "line-strong";
  const fill = { danger: "fill-danger", leaf: "fill-leaf", muted: "fill-muted", "line-strong": "fill-line-strong" }[wood];
  const stroke = { danger: "stroke-danger", leaf: "stroke-leaf", muted: "stroke-muted", "line-strong": "stroke-line-strong" }[wood];
  const grown = isMatch === true ? 1 : Math.min(SHORT_OF_BASE, (progress ?? 0) - 1);
  return (
    <g strokeLinecap="round">
      {twigs.map(({ path, width }) => (
        <path className={cx("transition-colors", stroke)} d={path} key={path} strokeWidth={width} />
      ))}
      <path className={cx("transition-colors", stroke)} d={stalks} strokeWidth={1.5} />
      <path className={cx("transition-colors", isTreeBuilt ? "fill-line-strong" : fill)} d={stem} />
      {bud !== null && (
        <path
          className={cx("transition-colors", fill)}
          d={BUD_PATH}
          transform={`translate(${bud.x} ${bud.y}) rotate(${bud.angle})`}
        />
      )}
      {grown > 0 && (
        <path
          className={cx("fill-none", stroke)}
          d={spine}
          pathLength={1}
          strokeDasharray="1 1"
          strokeDashoffset={1 - grown}
          strokeWidth={isMatch === true ? 9 : 5}
        />
      )}
    </g>
  );
}

/**
 * Text at a point of the drawing. It lives outside the view box, so it doesn't shrink on a phone. The
 * letters keep a gap to a leaf that happens to be behind them.
 */
function Label({ at: { x, y, anchor, shift }, isMono = false, children }: { at: LabelPlace; isMono?: boolean; children: string }) {
  return (
    <text
      className={cx("fill-ink stroke-surface text-13 [paint-order:stroke]", isMono && "font-mono")}
      dy={shift}
      strokeLinejoin="round"
      strokeWidth={5}
      textAnchor={anchor}
      x={`${(100 * x) / VIEW.width}%`}
      y={`${(100 * y) / VIEW.height}%`}
    >
      {children}
    </text>
  );
}

/** What the looks of the leaves mean. An epoch without any claim still shows what a claim would change. */
function Legend({ looks, hasTiniest, isHidden = false }: { looks: ReadonlySet<Look>; hasTiniest: boolean; isHidden?: boolean }) {
  const entries: { text: string; kind: GlyphKind; colour: string }[] = looks.has("wrong")
    ? [{ text: "No match", kind: "outline", colour: "text-danger" }]
    : looks.has("computed") || looks.has("pending")
      ? [{ text: "Computed in this browser", kind: "full", colour: "text-leaf" }]
      : [
          { text: "Claimed", kind: "full", colour: "text-leaf" },
          { text: "Not claimed", kind: "outline", colour: "text-leaf" },
          ...(looks.has("yours") ? [{ text: "Yours to claim", kind: "full", colour: "[&_path]:fill-blossom [&_path]:stroke-ink" } as const] : []),
        ];
  return (
    <p className={cx(CAPTION, isHidden && "invisible")}>
      <span className="w-full">Each leaf is a payout. Its area is the amount{hasTiniest && ", except for the tiniest"}.</span>
      {entries.map(({ text, kind, colour }) => (
        <span className="flex items-center gap-1.5" key={text}>
          <LeafGlyph className={colour} kind={kind} />
          {text}
        </span>
      ))}
    </p>
  );
}

// -------------------------------------------------------------- words

function statusOf({ isClaimed }: BranchLeaf, { status }: Branch): string {
  if (isClaimed) return "Claimed";
  if (status === "open") return "Ready to claim";
  return status === "proposed" || status === "review" ? "Coming up" : "Not claimed";
}

function describe(leaf: BranchLeaf, branch: Branch): string {
  const { symbol, decimals } = branch.asset;
  return `${shortAddress(leaf.account)}, ${amountText(leaf.amount, decimals).short} ${symbol}, ${statusOf(leaf, branch).toLowerCase()}`;
}

function summaryOf(branch: Branch): string {
  const { id, recipients, leaves, root } = branch;
  const claimed = leaves.filter(({ isClaimed }) => isClaimed).length;
  return [
    `Epoch ${id} as a branch with ${countOf(recipients, "payout")}.`,
    ...(recipients > leaves.length ? [`The ${leaves.length} largest are drawn as leaves.`] : []),
    `${countText(claimed)} of ${countOf(leaves.length, "leaf", "leaves")} ${claimed === 1 || leaves.length === 1 ? "is" : "are"} claimed.`,
    `The root is ${shortHex(root)}.`,
  ].join(" ");
}

// ------------------------------------------------------------- motion

/** From the first leaf to the last fork in about a second, however fast the computation was. */
const STEP = 1 / 30;

/**
 * Follows the real progress and never runs ahead of it. The number goes from 0 to 1 for the leaves
 * and on to 2 for the tree. The result only counts once the drawing has arrived there.
 */
function useDrawnProgress(recompute: Recompute | null): { progress: number; isMatch: boolean | null } {
  const target = recompute === null ? 0 : recompute.leaves + recompute.tree;
  const isMatch = recompute?.isMatch ?? null;
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    if (progress === target) return undefined;
    const frame = requestAnimationFrame(() => {
      if (progress > target) setProgress(target);
      // Whoever asked for less motion gets the end and nothing in between.
      else if (matchMedia("(prefers-reduced-motion: reduce)").matches) setProgress(isMatch === null ? 0 : target);
      else setProgress(Math.min(target, progress + STEP));
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [progress, target, isMatch]);
  return { progress, isMatch: progress === target ? isMatch : null };
}
