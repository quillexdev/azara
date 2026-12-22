/**
 * The next period to pay for, or null while it is still running. It ends at the
 * last period boundary the safe block has passed, so it covers more than one
 * period after a period that had too little to pay. See docs/04 section 2.
 */
export function nextPeriod(at: {
  nextStart: bigint;
  safeTime: bigint;
  period: bigint;
}): { start: bigint; end: bigint; covered: number } | null {
  if (at.period <= 0n) throw new RangeError("the period must be longer than zero seconds");
  if (at.safeTime < at.nextStart) return null;
  const covered = (at.safeTime - at.nextStart) / at.period;
  if (covered === 0n) return null;
  return { start: at.nextStart, end: at.nextStart + covered * at.period, covered: Number(covered) };
}
