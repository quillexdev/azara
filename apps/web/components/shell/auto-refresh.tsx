"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

const REFRESH_MS = 20_000;
const PROBE_TIMEOUT_MS = 5_000;

/**
 * Renders the open page again every few seconds. The shell adds it while the contracts don't
 * exist yet or the API is silent, so that an open page adapts by itself. Forms keep their entries.
 */
export function AutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    let isGone = false;
    async function refresh() {
      if (document.visibilityState === "visible" && (await isSiteReachable()) && !isGone) router.refresh();
    }
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => {
      isGone = true;
      clearInterval(timer);
    };
  }, [router]);
  return null;
}

/**
 * A refresh without an answer would replace the page by an error page of the browser, for example on
 * a phone in a tunnel or a computer that has just woken up. So a small file is asked for first.
 */
async function isSiteReachable(): Promise<boolean> {
  try {
    const { ok } = await fetch("/mark.svg", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return ok;
  } catch {
    return false;
  }
}
