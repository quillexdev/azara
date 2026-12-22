import "server-only";
import type { CallOptions } from "@/lib/api.ts";

const PATIENCE_MS = 2_500;

/** What the server found out for a page, for the browser to start with. */
export type First<T> = {
  /** Null when the API was silent. */
  data: T | null;
  /** By the clock of the server, in Unix seconds. */
  at: number;
};

/** Asks the API while the server renders a page, which appears without the answer rather than late. */
export async function firstAnswer<T>(ask: (options: CallOptions) => Promise<T>, revalidate: number): Promise<First<T>> {
  const at = Math.floor(Date.now() / 1_000);
  try {
    return { at, data: await ask({ revalidate, signal: AbortSignal.timeout(PATIENCE_MS) }) };
  } catch (error) {
    console.error("a page appears without an answer of the API:", error);
    return { at, data: null };
  }
}
