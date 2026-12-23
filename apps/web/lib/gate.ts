// Which pages open while the production site is closed. The server says so while it runs, in
// GET /v1/config, so opening the site needs no new deployment. See docs/11 section 5.
import type { ConfigResponse } from "@azara/protocol/api";

/** The proxy tells the pages through this request header that the site is closed. */
export const CLOSED_HEADER = "x-azara-closed";
/** Where the opening page lives. Visitors only ever see it at `/`. */
export const OPENING_PATH = "/opening";

/** Only machines ask below /.well-known, and for them a missing file has to be missing. */
const ALWAYS_OPEN = ["/docs", "/security", "/terms", "/privacy", "/.well-known"];
const KEEP_MS = 15_000;

export function opensWhileClosed(pathname: string): boolean {
  return ALWAYS_OPEN.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

type Sources = {
  /** The API, which knows it. */
  load: () => Promise<Pick<ConfigResponse, "env" | "siteOpen">>;
  /** Whether the site can't be open yet, asked while the API has never answered. */
  guess: () => Promise<boolean>;
  now?: () => number;
};

/**
 * Remembers the answer for a few seconds, so that a page doesn't wait for it every time. When the
 * API is silent, the last answer stays. While nobody has answered, the site counts as open: a live
 * site must never claim that it isn't, and pages without a configuration refuse every transaction
 * anyway.
 */
export function createGate({ load, guess, now = Date.now }: Sources) {
  let isClosed: boolean | null = null;
  let checkedAt = Number.NEGATIVE_INFINITY;
  let pending: Promise<void> | null = null;

  const refresh = async () => {
    try {
      const { env, siteOpen } = await load();
      isClosed = env === "production" && !siteOpen;
    } catch {
      // The pages show by themselves that the API is down.
      isClosed ??= await guess().catch(() => null);
    }
    checkedAt = now();
  };

  return async function isSiteClosed(): Promise<boolean> {
    if (now() - checkedAt >= KEEP_MS) {
      pending ??= refresh().finally(() => {
        pending = null;
      });
      await pending;
    }
    return isClosed ?? false;
  };
}
