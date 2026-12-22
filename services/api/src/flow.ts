// Keeps many visitors from becoming many requests to the chain.
import { setTimeout as sleep } from "node:timers/promises";
import { AzaraError } from "@azara/protocol";
import { isApiCode, RateLimited } from "./errors.ts";

/** The website gives up after eight seconds, so an answer after that helps nobody. */
const CHAIN_LIMIT_MS = 6_000;
/** About as long as a slow task in a queue takes. */
const ASK_AGAIN_SECONDS = 30;

/** What the chain answers, or UPSTREAM_UNAVAILABLE when it fails or takes too long. The work itself goes on. */
export async function fromChain<T>(work: Promise<T>, withinMs = CHAIN_LIMIT_MS): Promise<T> {
  const done = new AbortController();
  const limit = sleep(withinMs, undefined, { signal: done.signal, ref: false }).then(() => {
    throw new Error(`the chain gave no answer within ${withinMs} ms`);
  });
  try {
    return await Promise.race([work, limit]);
  } catch (error) {
    if (error instanceof AzaraError && isApiCode(error.code)) throw error;
    throw new AzaraError("UPSTREAM_UNAVAILABLE", undefined, { cause: error });
  } finally {
    done.abort();
  }
}

/**
 * Remembers answers for a while. Requests for the same key share one run, also when they come
 * while it is still going. A failure is not remembered.
 */
export function createCache<Value>({ size, keepMs }: { size: number; keepMs: (value: Value) => number }) {
  const entries = new Map<string, { value: Promise<Value>; endsAt: number }>();
  return async (key: string, load: () => Promise<Value>): Promise<Value> => {
    const known = entries.get(key);
    if (known !== undefined && known.endsAt > performance.now()) return await known.value;
    const entry = { value: load(), endsAt: Number.POSITIVE_INFINITY };
    entries.delete(key);
    entries.set(key, entry);
    const [oldest] = entries.keys();
    if (entries.size > size && oldest !== undefined) entries.delete(oldest);
    try {
      const value = await entry.value;
      entry.endsAt = performance.now() + keepMs(value);
      return value;
    } catch (error) {
      if (entries.get(key) === entry) entries.delete(key);
      throw error;
    }
  };
}

/**
 * Runs `parallel` tasks at a time and lets `longest` more wait. Whoever comes after that is turned
 * away. So is a visitor who has `each` tasks in here, or a single one could keep out all others.
 */
export function createQueue({ parallel, longest, each }: { parallel: number; longest: number; each: number }) {
  const waiting: (() => void)[] = [];
  const tasksOf = new Map<string, number>();
  let running = 0;
  return async <T>(visitor: string, task: () => Promise<T>): Promise<T> => {
    const own = tasksOf.get(visitor) ?? 0;
    if (own >= each) throw new RateLimited(ASK_AGAIN_SECONDS);
    if (running >= parallel && waiting.length >= longest) throw new AzaraError("UPSTREAM_UNAVAILABLE");
    tasksOf.set(visitor, own + 1);
    if (running < parallel) running += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve)); // takes over the place of a task that ended
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next === undefined) running -= 1;
      else next();
      const left = (tasksOf.get(visitor) ?? 1) - 1;
      if (left === 0) tasksOf.delete(visitor);
      else tasksOf.set(visitor, left);
    }
  };
}

/**
 * Loads values for keys that come one by one. What is asked for while a load is running waits and
 * goes into the next one together, so the number of loads doesn't grow with the number of keys.
 */
export function createLoader<Key, Value>(loadMany: (keys: Key[]) => Promise<Value[]>, most: number) {
  let waiting: { key: Key; resolve: (value: Value) => void; reject: (error: unknown) => void }[] = [];
  let isBusy = false;
  const work = async () => {
    isBusy = true;
    while (waiting.length > 0) {
      const batch = waiting.slice(0, most);
      waiting = waiting.slice(most);
      try {
        const values = await loadMany(batch.map(({ key }) => key));
        values.forEach((value, i) => batch[i]?.resolve(value));
      } catch (error) {
        for (const { reject } of batch) reject(error);
      }
    }
    isBusy = false;
  };
  return (key: Key): Promise<Value> =>
    new Promise((resolve, reject) => {
      waiting.push({ key, resolve, reject });
      if (!isBusy) void work();
    });
}
