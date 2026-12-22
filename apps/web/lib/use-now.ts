"use client";

import { useSyncExternalStore } from "react";
import { readChainTime } from "./chain-time.ts";

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(() => {
    for (const notify of listeners) notify();
  }, 1_000);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
}

/**
 * The current time in seconds, one clock for the whole page. It is null on the server and in the
 * first render of the browser, because the two would never agree. On a page with a `ChainClock` it
 * is the time on the chain.
 */
export function useNow(): number | null {
  return useSyncExternalStore(subscribe, readChainTime, () => null);
}
