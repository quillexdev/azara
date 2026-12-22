// Counts the requests of every client in memory. With two replicas each one counts for itself.
import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { Context, MiddlewareHandler } from "hono";
import type { AppEnv } from "../context.ts";
import { RateLimited } from "../errors.ts";

const WINDOW_MS = 60_000;
const READS = 120;
const WRITES = 10;
/** The pages that the website renders come from the few addresses of its hosting, whoever reads them. */
const READS_OF_SITE = 3_000;
/** Keeps the memory small when requests come from everywhere at once. The oldest are forgotten first. */
const MOST_CLIENTS = 100_000;

export function limitRate(siteKey: string | null): MiddlewareHandler<AppEnv> {
  const read = createLimiter(READS);
  const write = createLimiter(WRITES);
  const readOfSite = createLimiter(READS_OF_SITE);
  return async (c, next) => {
    const client = clientOf(c);
    c.set("visitor", client);
    const isSite = siteKey !== null && isSame(c.req.header("X-Azara-Site") ?? "", siteKey);
    const wait = (c.req.method === "POST" ? write : isSite ? readOfSite : read)(client);
    if (wait > 0) throw new RateLimited(wait);
    await next();
  };
}

/** Takes the same time wherever the two differ. The hashes have the same length, as the comparison needs. */
function isSame(given: string, expected: string): boolean {
  const hash = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(hash(given), hash(expected));
}

/** Lets a client pass `limit` times a minute. Returns 0, or how many seconds it has to wait. */
export function createLimiter(limit: number, now = () => performance.now(), mostClients = MOST_CLIENTS): (client: string) => number {
  // A Map keeps the order in which keys were added, so the first window is always the oldest.
  const windows = new Map<string, { endsAt: number; left: number }>();
  return (client) => {
    const time = now();
    for (const [key, { endsAt }] of windows) {
      if (endsAt > time && windows.size < mostClients) break;
      windows.delete(key);
    }
    const window = windows.get(client) ?? { endsAt: time + WINDOW_MS, left: limit };
    windows.set(client, window);
    if (window.left === 0) return Math.ceil((window.endsAt - time) / 1_000);
    window.left -= 1;
    return 0;
  };
}

/**
 * Railway's proxy sets X-Real-IP itself on everything that comes from the internet, whatever the
 * client sent. X-Forwarded-For can hold values that the client made up, so nothing reads it.
 */
function clientOf(c: Context<AppEnv>): string {
  const real = c.req.header("X-Real-IP") ?? "";
  return clientKey(isIP(real) === 0 ? (c.env.incoming?.socket.remoteAddress ?? "") : real);
}

/** One key for each IPv4 address, and one for each /64 of IPv6, because a customer usually gets a whole one. */
export function clientKey(address: string): string {
  const [, mapped] = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address) ?? [];
  if (mapped !== undefined || isIP(address) !== 6) return mapped ?? address;
  const [start = [], end] = address.split("::").map((part) => part.split(":").filter((group) => group !== ""));
  const missing = end === undefined ? 0 : 8 - start.length - end.length;
  const groups = [...start, ...Array<string>(missing).fill("0"), ...(end ?? [])];
  return groups.slice(0, 4).map((group) => Number.parseInt(group, 16).toString(16)).join(":");
}
