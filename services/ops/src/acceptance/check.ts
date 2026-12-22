// How a scenario says what it expects. The message is all that is left of a failure later, so it
// names both what was found and what was wanted.
import { inspect, isDeepStrictEqual } from "node:util";

export function must(condition: boolean, problem: string): asserts condition {
  if (!condition) throw new Error(problem);
}

export function mustEqual(what: string, found: unknown, wanted: unknown): void {
  if (isDeepStrictEqual(found, wanted)) return;
  const show = (value: unknown) => inspect(value, { breakLength: Infinity, depth: 5, maxArrayLength: 40, maxStringLength: 200 });
  throw new Error(`${what} is ${show(found)}, not ${show(wanted)}`);
}

/** The value, when there is one. */
export function present<T>(value: T | null | undefined, problem: string): T {
  if (value === null || value === undefined) throw new Error(problem);
  return value;
}
