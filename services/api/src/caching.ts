/** Values for Cache-Control. See docs/07 section 1. */
export const CACHE = {
  /** Lists and totals. */
  list: "public, max-age=10, stale-while-revalidate=60",
  /** A single thing that can change with the next block. */
  live: "no-cache",
  /** Found by its hash, so it never changes. */
  forever: "public, max-age=31536000, immutable",
  never: "no-store",
} as const;
