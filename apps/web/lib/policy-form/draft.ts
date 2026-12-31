"use client";

// Keeps what somebody types on the create page in the storage of this tab, so that neither a reload
// nor contracts that come later cost them their work. It is gone when the tab closes.
import type { Address, Hex } from "@azara/protocol";
import { useSyncExternalStore } from "react";
import { z } from "zod";
import { createEntries, NO_ENTRIES, STEPS } from "./create.ts";

const KEY = "azara_create";

const address = z.custom<Address>((value) => typeof value === "string" && /^0x[0-9a-f]{40}$/.test(value));
const hash = z.custom<Hex>((value) => typeof value === "string" && /^0x[0-9a-f]{64}$/.test(value));

/** A distributor that a wallet was asked to create. Its address is known before the transaction exists. */
const sent = z.object({
  distributor: address,
  asset: address,
  owner: address,
  splitter: z.object({
    beneficiary: address,
    shareBps: z.number(),
    /** Null until a receipt or the API has named it. */
    address: address.nullable(),
  }).nullable(),
  /** False while nobody has seen the distributor on chain. */
  isCreated: z.boolean(),
  /** The transaction that created it. Null when the page was closed before the receipt, and in older drafts. */
  hash: hash.nullable().default(null),
});
export type Sent = z.infer<typeof sent>;

const draft = z.object({
  step: z.number().int().min(0).max(STEPS.length - 1),
  entries: createEntries,
  /** Part of the address of the new distributor. The same salt can't create a second one with the same settings. */
  salt: hash.nullable(),
  sent: sent.nullable(),
});
export type Draft = z.infer<typeof draft>;

export const NO_DRAFT: Draft = { step: 0, entries: NO_ENTRIES, salt: null, sent: null };

/** Entries of an older version of this page could have another shape. Those are dropped. */
export function parseDraft(text: string | null): Draft {
  if (text === null) return NO_DRAFT;
  try {
    return draft.parse(JSON.parse(text));
  } catch {
    return NO_DRAFT;
  }
}

let current: Draft | null = null;
const listeners = new Set<() => void>();

/** The draft as it is right now, for code that goes on after a pause. */
export function readDraft(): Draft {
  if (current === null) {
    try {
      current = parseDraft(sessionStorage.getItem(KEY));
    } catch {
      current = NO_DRAFT; // storage is switched off, so the entries last as long as the page
    }
  }
  return current;
}

export function changeDraft(change: (draft: Draft) => Draft): void {
  current = change(readDraft());
  try {
    sessionStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Storage is switched off or full.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDraft(): Draft {
  return useSyncExternalStore(subscribe, readDraft, () => NO_DRAFT);
}
