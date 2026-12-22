"use client";

import { useEffect } from "react";
import { setChainTime } from "@/lib/chain-time.ts";

/**
 * Sets every `Countdown` of the page by the chain instead of the visitor's clock:
 * `<ChainClock at={chainTime(distributor.asOfTime)} />`. It shows nothing.
 */
export function ChainClock({ at }: { at: number }) {
  useEffect(() => {
    setChainTime(at);
  }, [at]);
  return null;
}
