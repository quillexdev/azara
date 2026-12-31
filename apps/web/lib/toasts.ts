"use client";

// Short messages that outlive the page they started on, for example when somebody leaves while a
// transaction is still on its way. `Toaster` in the shell shows them.
import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";

export type Toast = {
  id: number;
  /** A failure stays until it is closed. */
  tone: "done" | "failed";
  text: ReactNode;
  link?: { href: string; text: string } | undefined;
  /** What somebody has to copy by hand. */
  toCopy?: string | undefined;
};

const SHOWN_MS = 10_000;
const NONE: readonly Toast[] = [];

let toasts = NONE;
let lastId = 0;
const listeners = new Set<() => void>();

function change(next: readonly Toast[]): void {
  toasts = next;
  for (const listener of listeners) listener();
}

/** Returns what `closeToast` needs. */
export function showToast(toast: Omit<Toast, "id">): number {
  const id = ++lastId;
  change([...toasts, { ...toast, id }]);
  if (toast.tone === "done") {
    setTimeout(() => {
      closeToast(id);
    }, SHOWN_MS);
  }
  return id;
}

export function closeToast(id: number): void {
  change(toasts.filter((toast) => toast.id !== id));
}

export function useToasts(): readonly Toast[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => toasts,
    () => NONE,
  );
}
