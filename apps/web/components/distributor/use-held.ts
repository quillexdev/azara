"use client";

import type { Address } from "@azara/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Held } from "./held.ts";

/**
 * What these splitters hold on chain, for as long as `place` is on the screen. It is read when somebody
 * comes there, and again with every refresh of the page, which brings a new list. Until the first
 * answer, and when the chain is silent, the map is empty or holds what was read last.
 */
export function useHeld(splitters: readonly { address: Address }[], isWanted: boolean) {
  const place = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<ReadonlyMap<Address, Held>>(new Map());
  const turns = useRef(0);

  /** After a transaction, `blockNumber` is the one of its receipt. */
  const read = useCallback(
    async (blockNumber?: bigint) => {
      turns.current += 1;
      const turn = turns.current;
      try {
        const [{ readHeld }, { publicClient }] = await Promise.all([import("./held.ts"), import("@/lib/chain.ts")]);
        const found = await readHeld(publicClient, splitters.map(({ address }) => address), blockNumber);
        // An older question can be answered later.
        if (turn === turns.current) setHeld(found);
      } catch {
        // The next refresh asks again.
      }
    },
    [splitters],
  );

  useEffect(() => {
    if (!isWanted || place.current === null) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1)?.isIntersecting === true) void read();
    });
    observer.observe(place.current);
    return () => {
      observer.disconnect();
    };
  }, [isWanted, read]);

  return { place, held, read };
}
