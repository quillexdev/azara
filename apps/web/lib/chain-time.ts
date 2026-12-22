// What time it is on the chain. Contracts go by the time of their blocks, and the clock of a
// visitor can be wrong by hours, so a countdown doesn't rely on that clock alone.

/**
 * For the server: the time on the chain when an answer of the API arrived. The next block carries
 * the time of day. So when the API is behind, the clock of this server is the better one.
 */
export function chainTime(asOfTime: number): number {
  return Math.max(asOfTime, Math.floor(Date.now() / 1_000));
}

/** How far the chain is ahead of the clock of this device, in seconds. Null until a page has said so. */
let ahead: number | null = null;

/** A page always arrives late and never early. So of all times it has named, the one furthest ahead is the most exact. */
export function setChainTime(at: number): void {
  const next = at - Date.now() / 1_000;
  ahead = ahead === null ? next : Math.max(ahead, next);
}

/** For the browser: the time on the chain now. Until a page has named one, the clock of the device counts. */
export function readChainTime(): number {
  return Math.floor(Date.now() / 1_000 + (ahead ?? 0));
}
