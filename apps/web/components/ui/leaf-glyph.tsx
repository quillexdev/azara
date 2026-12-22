// A client component for the reason given in icons.tsx.
"use client";

import { cx } from "@/lib/classes.ts";

export type GlyphKind = "dashed" | "outline" | "half" | "full" | "cross";

/** The outline of one leaf on a grid of 14, pointing to the top right. */
const LEAF = "M2 12C1.6 6 5.5 2 12 2c.4 6-3.5 10.4-10 10Z";

/** A leaf that fills up as an epoch moves on. The word next to it says the same. */
export function LeafGlyph({ kind, className }: { kind: GlyphKind; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={cx("size-3.5 shrink-0", className)}
      fill="none"
      focusable="false"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeWidth="1.4"
      viewBox="0 0 14 14"
    >
      {kind === "cross" ? (
        <path d="m3 3 8 8m0-8-8 8" strokeLinecap="round" />
      ) : (
        <>
          <path
            d={LEAF}
            fill={kind === "full" ? "currentColor" : "none"}
            strokeDasharray={kind === "dashed" ? "2 1.6" : undefined}
          />
          {kind === "half" && <path d="M2 12 12 2c.4 6-3.5 10.4-10 10Z" fill="currentColor" />}
        </>
      )}
    </svg>
  );
}
