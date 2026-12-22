import type { ReactNode } from "react";
import { cx } from "@/lib/classes.ts";
import { LeafGlyph } from "./leaf-glyph.tsx";
import type { GlyphKind } from "./leaf-glyph.tsx";

export type Tone = "neutral" | "leaf" | "warn" | "danger" | "blossom";

const TONES: Record<Tone, string> = {
  neutral: "text-muted",
  leaf: "text-leaf",
  warn: "text-warn",
  danger: "text-danger",
  // Yellow is never a text colour, so it is the ground here.
  blossom: "rounded-control bg-blossom px-2 text-on-blossom",
};

type Props = {
  /** `blossom` is only for money that can be claimed now. */
  tone: Tone;
  glyph: GlyphKind;
  /** The status in words. Colour and sign only repeat it. */
  children: ReactNode;
};

export function StatusTag({ tone, glyph, children }: Props) {
  return (
    <span className={cx("inline-flex items-baseline gap-1.5 whitespace-nowrap text-15 font-medium", TONES[tone])}>
      <LeafGlyph className="self-center" kind={glyph} />
      {children}
    </span>
  );
}
