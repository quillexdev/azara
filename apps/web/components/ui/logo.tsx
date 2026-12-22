// The logo of docs/09 section 9. The same shapes are in public/mark.svg and public/wordmark.svg.
import { cx } from "@/lib/classes.ts";

/** Two leaves of unequal size on one stem: together they look like an A. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={cx("size-8 shrink-0", className)} focusable="false" viewBox="0 0 32 32">
      <MarkShapes />
    </svg>
  );
}

function MarkShapes() {
  return (
    <g fill="currentColor">
      <path d="M4.6 28.9 C7.9 19.6 11.6 11.200 16.6 3.100 L18.5 4.200 C13.7 12.100 10.200 20.300 7.100 29.700 Z" />
      <path d="M17.200 3.300 C24.900 8.300 28.900 17.700 27.500 29.500 C20.600 24.800 16.300 15.600 17.200 3.300 Z" />
      <path d="M9.800 20.900 C12.300 17.600 15.900 16.700 19.600 18.500 C17.100 21.900 13.500 22.800 9.800 20.900 Z" />
    </g>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-2 text-leaf", className)}>
      <Mark />
      <span className="text-21 font-bold tracking-[-0.02em] text-ink">Azara</span>
    </span>
  );
}
