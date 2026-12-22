// The logo of docs/09 section 9. A client component for the reason given in icons.tsx.
"use client";

import { cx } from "@/lib/classes.ts";
import { MARK, NAME } from "./logo-paths.ts";

/** Takes its colour from the text around it. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={cx("h-8 shrink-0 fill-current", className)} focusable="false" viewBox="0 0 32 32">
      <path d={MARK} />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={cx("h-8 shrink-0", className)} focusable="false" viewBox="0 0 98 32">
      <path className="fill-leaf" d={MARK} />
      <path className="fill-ink" d={NAME} fillRule="evenodd" transform="translate(38 8) scale(.8)" />
    </svg>
  );
}
