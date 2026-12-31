"use client";

import { useEffect, useRef } from "react";
import type { RecomputeState } from "./marks.ts";

/**
 * On a phone the steps of a recompute stand below its button, and the result below the steps. After a press,
 * announced with `follow()`, the steps come into sight, and once more what has come out in the end. Whoever
 * scrolls away in between stays there until then. A page that begins by itself never moves.
 */
export function useInSight({ phase }: RecomputeState) {
  const steps = useRef<HTMLOListElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const isFollowed = useRef(false);

  useEffect(() => {
    if (!isFollowed.current || phase === "idle") return;
    if (phase !== "running") isFollowed.current = false;
    const place = phase === "running" ? steps : result;
    place.current?.scrollIntoView({ block: "nearest" });
  }, [phase]);

  const follow = () => { isFollowed.current = true; };
  return { steps, result, follow };
}
