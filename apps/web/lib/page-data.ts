// How the pages read a link and load their parts on the server.
import { ApiError, explainError } from "./errors.ts";
import type { Explanation } from "./errors.ts";

/** What stands behind the question mark of a link. Anybody can write anything there. */
export type SearchParams = Record<string, string | string[] | undefined>;

/** Somebody can name a value twice. Then the first one counts. */
export function firstOf(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Loads one page of a list. A cursor that the API doesn't know leads back to the first page. */
export async function loadFrom<T>(cursor: string | undefined, load: (cursor?: string) => Promise<T>): Promise<T> {
  try {
    return await load(cursor);
  } catch (error) {
    if (cursor === undefined || !(error instanceof ApiError) || error.code !== "BAD_REQUEST") throw error;
    return load();
  }
}

export type Part<T> = { data: T; explanation: null } | { data: null; explanation: Explanation };

/** For a part of a page that may be missing without taking the rest away. */
export async function loadPart<T>(name: string, load: () => Promise<T>): Promise<Part<T>> {
  try {
    return { data: await load(), explanation: null };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // That something doesn't exist is an answer, and nothing to look into.
    if (!error.code.endsWith("NOT_FOUND")) console.error(`${name} could not be loaded:`, error);
    return { data: null, explanation: explainError(error) };
  }
}
