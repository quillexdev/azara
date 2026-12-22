"use client";

import { cx } from "@/lib/classes.ts";
import { countdownText, dateText, isoText } from "@/lib/format.ts";
import { useNow } from "@/lib/use-now.ts";

type Props = {
  /** Unix seconds. */
  to: number;
  /** What stands there once the time has come. */
  doneText: string;
  className?: string;
};

/** Counts down in the browser. Before that, and without JavaScript, the date stands there. */
export function Countdown({ to, doneText, className }: Props) {
  const now = useNow();
  const text = now === null ? dateText(to) : now >= to ? doneText : countdownText(to - now);
  // Tabular digits keep their place while they tick. This typeface widens periods and commas along
  // with them, so amounts and dates don't use them.
  return (
    <time className={cx("tabular-nums", className)} dateTime={isoText(to)} title={dateText(to)}>
      {text}
    </time>
  );
}
