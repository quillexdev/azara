"use client";

import { closeToast, useToasts } from "@/lib/toasts.ts";
import { ExternalLink } from "./external-link.tsx";
import { AlertIcon, CheckIcon, CrossIcon } from "./icons.tsx";

/**
 * Shows what `showToast` announces. The shell holds one for every page, and the wallet dialog another:
 * nobody can hear or press what stands behind an open dialog.
 */
export function Toaster() {
  const toasts = useToasts();
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 bottom-4 z-50 grid justify-items-end gap-2"
      role="status"
    >
      {toasts.map(({ id, tone, text, link, toCopy }) => (
        <div
          className="pointer-events-auto flex w-full max-w-dialog items-start gap-3 rounded-panel border border-line-strong bg-surface py-3 pr-1 pl-4 shadow-float"
          key={id}
        >
          {tone === "done" ? <CheckIcon className="mt-1 text-leaf" /> : <AlertIcon className="mt-1 text-danger" />}
          <p className="min-w-0 flex-1 py-0.5">
            {text}
            {link !== undefined && (
              <>
                {" "}
                <ExternalLink className="whitespace-nowrap" href={link.href}>{link.text}</ExternalLink>
              </>
            )}
            {/* One click selects all of it. The text of a button can't be selected. */}
            {toCopy !== undefined && <span className="block font-mono text-15 wrap-anywhere select-all">{toCopy}</span>}
          </p>
          <button
            aria-label="Close this message"
            className="-my-1.5 flex size-11 shrink-0 items-center justify-center rounded-control text-muted hover:text-ink"
            onClick={() => {
              closeToast(id);
            }}
            type="button"
          >
            <CrossIcon className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
