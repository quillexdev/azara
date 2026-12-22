"use client";

import { useEffect, useState } from "react";

const SHOWN_MS = 2_000;

/** `copied` stays true for a moment after `copy` has worked. */
export function useCopy(text: string): { copied: boolean; copy: () => void } {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(false);
    }, SHOWN_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
      },
      () => {
        // Refused by the browser. The text stays on the page and can be selected by hand.
      },
    );
  };
  return { copied, copy };
}
