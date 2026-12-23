import "server-only";
import type { CallOptions } from "./api.ts";

const PATIENCE_MS = 2_500;

/** What the server found out for a page, for the browser to start with. */
export type First<T> = {
  /** Null when the API was silent. */
  data: T | null;
  /** By the clock of the server, in Unix seconds. */
  at: number;
};

type Options = {
  /** For how many seconds an answer may be used again. Without it, everybody gets an answer of their own. */
  revalidate?: number;
  /** How long to wait for it. */
  patienceMs?: number;
};

/** Asks the API while the server renders something, which appears without the answer rather than late or not at all. */
export async function firstAnswer<T>(
  ask: (options: CallOptions) => Promise<T>,
  { revalidate, patienceMs = PATIENCE_MS }: Options,
): Promise<First<T>> {
  const at = Math.floor(Date.now() / 1_000);
  try {
    return { at, data: await ask({ revalidate, signal: AbortSignal.timeout(patienceMs) }) };
  } catch (error) {
    console.error("rendered without an answer of the API:", error);
    return { at, data: null };
  }
}
