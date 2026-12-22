import "server-only";
import type { CallOptions } from "@/lib/api.ts";

const PATIENCE_MS = 2_500;

/** Asks the API while the server renders a page, which appears without the answer rather than late. */
export async function firstAnswer<T>(ask: (options: CallOptions) => Promise<T>, revalidate: number): Promise<T | null> {
  try {
    return await ask({ revalidate, signal: AbortSignal.timeout(PATIENCE_MS) });
  } catch (error) {
    console.error("a page appears without an answer of the API:", error);
    return null;
  }
}
