// A client component for the reason given in icons.tsx.
"use client";

/** A bare twig with one bud, for places where nothing has grown yet. */
export function Sprig() {
  return (
    <svg
      aria-hidden="true"
      className="h-24 w-32 shrink-0 text-line-strong"
      fill="none"
      focusable="false"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
      viewBox="0 0 128 96"
    >
      <path d="M6 92C30 84 58 66 80 40c8-9 14-16 20-22" />
      <path d="M46 72c-4-8-10-13-18-16M66 55c8 0 16 2 23 6M84 35c-4-6-9-10-15-12" />
      <path className="text-leaf" d="M100 18c-1-7 3-12 11-15 2 8-2 14-11 15Zm0 0c4-5 7-9 11-15" />
    </svg>
  );
}
