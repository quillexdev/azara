import type { EpochState } from "@azara/protocol/api";
import { StatusTag } from "@/components/ui/status-tag.tsx";
import type { Tone } from "@/components/ui/status-tag.tsx";
import type { GlyphKind } from "@/components/ui/leaf-glyph.tsx";

type Look = { text: string; tone: Tone; glyph: GlyphKind };

const EPOCH: Record<EpochState, Look> = {
  proposed: { text: "Proposed", tone: "neutral", glyph: "dashed" },
  stale: { text: "Expired proposal", tone: "warn", glyph: "dashed" },
  review: { text: "In review", tone: "neutral", glyph: "half" },
  open: { text: "Open", tone: "leaf", glyph: "full" },
  ended: { text: "Ended", tone: "neutral", glyph: "outline" },
  cancelled: { text: "Cancelled", tone: "danger", glyph: "cross" },
  closed: { text: "Closed", tone: "neutral", glyph: "outline" },
};

export function EpochStatus({ status }: { status: EpochState }) {
  const { text, tone, glyph } = EPOCH[status];
  return (
    <StatusTag glyph={glyph} tone={tone}>
      {text}
    </StatusTag>
  );
}
