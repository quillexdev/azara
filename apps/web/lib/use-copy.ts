"use client";

import { useState } from "react";
import { COPY_REFUSED } from "./errors.ts";
import { closeToast, showToast } from "./toasts.ts";

const SHOWN_MS = 2_000;
/** The message about the last text that wasn't copied. Whatever is copied next, it is out of date. */
let refusal = 0;

/**
 * `copied` stays true for a moment after `copy` has worked. When the browser refuses, a message says so
 * and shows the text. `isSelectable` means that it stands next to the button already, and not inside of it.
 */
export function useCopy(text: string, isSelectable = false): { copied: boolean; copy: () => void } {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    let hasWorked = true;
    try {
      // Some phones have no clipboard at all, and neither has a page without https.
      await navigator.clipboard.writeText(text);
    } catch {
      hasWorked = false;
    }
    setCopied(hasWorked);
    setTimeout(setCopied, SHOWN_MS, false);
    closeToast(refusal);
    if (!hasWorked) refusal = showToast({ tone: "failed", text: COPY_REFUSED, toCopy: isSelectable ? undefined : text });
  };
  return { copied, copy: () => void copy() };
}
