import type { Hex } from "@azara/protocol";
import { cx } from "@/lib/classes.ts";
import { explorer } from "@/lib/config.ts";
import { dateText, isoText } from "@/lib/format.ts";
import { ExternalLink } from "./external-link.tsx";
import { LeafGlyph } from "./leaf-glyph.tsx";
import type { GlyphKind } from "./leaf-glyph.tsx";

export type TimelineItem = {
  label: string;
  /** Null while the time isn't known. */
  at: number | null;
  /** `stopped` is where a cancelled story ends. */
  state: "done" | "current" | "upcoming" | "stopped";
  transaction?: Hex | null;
  /** One more sentence, if the label isn't enough. */
  note?: string;
};

const GLYPHS: Record<TimelineItem["state"], GlyphKind> = {
  done: "full", current: "half", upcoming: "outline", stopped: "cross",
};

const COLOURS: Record<TimelineItem["state"], string> = {
  done: "text-leaf", current: "text-leaf", upcoming: "text-line-strong", stopped: "text-danger",
};

/** From the middle of one leaf to the middle of the next. */
const LINE =
  "before:absolute before:top-[11px] before:-bottom-[11px] before:left-[7px] before:border-l last:before:hidden md:before:top-[7px] md:before:right-0 md:before:bottom-auto md:before:left-0 md:before:border-t md:before:border-l-0";
const lineTo = ({ state }: TimelineItem) => (state === "done" ? "before:border-leaf" : "before:border-dashed before:border-line-strong");

/** The steps of an epoch, from top to bottom on a phone and from left to right on a wide screen. */
export function Timeline({ label, items }: { label: string; items: readonly TimelineItem[] }) {
  return (
    <ol aria-label={label} className="md:flex">
      {items.map((item, index) => (
        <li
          aria-current={item.state === "current" ? "step" : undefined}
          className={cx("relative flex-1 pb-6 pl-6 last:pb-0 md:pt-6 md:pr-4 md:pb-0 md:pl-0", LINE, lineTo(item))}
          key={`${index} ${item.label}`}
        >
          <LeafGlyph
            className={cx("absolute top-1 left-0 bg-bg md:top-0", COLOURS[item.state])}
            kind={GLYPHS[item.state]}
          />
          <p className={cx("text-15 font-medium", item.state === "upcoming" && "text-muted")}>{item.label}</p>
          {item.at !== null && (
            <time className="block text-15 text-muted" dateTime={isoText(item.at)}>
              {dateText(item.at)}
            </time>
          )}
          {item.note !== undefined && <p className="text-15 text-muted">{item.note}</p>}
          <TransactionLink hash={item.transaction ?? null} />
        </li>
      ))}
    </ol>
  );
}

function TransactionLink({ hash }: { hash: Hex | null }) {
  const url = hash === null ? null : explorer.transaction(hash);
  if (url === null) return null;
  return (
    <ExternalLink className="-my-3 inline-block py-3 text-15" href={url}>
      Transaction
    </ExternalLink>
  );
}
