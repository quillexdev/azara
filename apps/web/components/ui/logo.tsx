// The logo of docs/09 section 9, drawn on a grid of 32. The files in public/ hold the same shapes.
// A client component for the reason given in icons.tsx.
"use client";

import { cx } from "@/lib/classes.ts";

/** Two leaves of unequal size on one stem: together they look like an A. */
const MARK =
  "M3.4 28.4A64 64 0 0 1 15.6 2.6L17.6 3.8A60 60 0 0 0 6.6 29.6ZM18.2 3.4A24 24 0 0 1 28.4 29.8A24 24 0 0 1 18.2 3.4ZM9.2 20.6A5.4 5.4 0 0 1 17.8 17.6A5.4 5.4 0 0 1 9.2 20.6Z";
const NAME =
  "M0 20.4 7.1 0h3.8L18 20.4h-3.8l-1.4-4.3H5.2l-1.4 4.3ZM6.2 13h5.6L9 4.2ZM19.3 6.4h11.3v2.8l-6.8 8.1h7v3.1H18.9v-2.8l6.8-8.1h-6.4ZM39.6 6.2a7.2 7.2 0 0 0 0 14.4 7.2 7.2 0 0 0 3.8-1.1v.9h3.5v-14h-3.5v.9a7.2 7.2 0 0 0-3.8-1.1Zm0 3.2a4 4 0 0 1 0 8 4 4 0 0 1 0-8ZM50 6.4h3.5v2c1-1.5 2.7-2.3 5.2-2.2v3.4c-3.5-.1-5.2 1.4-5.2 4.4v6.4H50ZM67 6.2a7.2 7.2 0 0 0 0 14.4 7.2 7.2 0 0 0 3.8-1.1v.9h3.5v-14h-3.5v.9a7.2 7.2 0 0 0-3.8-1.1Zm0 3.2a4 4 0 0 1 0 8 4 4 0 0 1 0-8Z";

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
