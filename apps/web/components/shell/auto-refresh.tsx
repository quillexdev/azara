"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

const REFRESH_MS = 20_000;

/**
 * Renders the open page again every few seconds. The shell adds it while the contracts don't
 * exist yet or the API is silent, so that an open page adapts by itself. Forms keep their entries.
 */
export function AutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, REFRESH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [router]);
  return null;
}
