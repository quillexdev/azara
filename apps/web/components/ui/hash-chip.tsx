"use client";

import type { Hex } from "@azara/protocol";
import { useCopy } from "@/lib/use-copy.ts";
import { CheckIcon, CopyIcon } from "./icons.tsx";

type Props = {
  hash: Hex;
  /** What it is the hash of, for assistive technology: `Root`, `Ledger hash`. */
  label: string;
};

/** A whole hash that can be copied. For an address use AddressChip, for two hashes HashCompare. */
export function HashChip({ hash, label }: Props) {
  const { copied, copy } = useCopy(hash);
  return (
    <span className="inline-flex max-w-full">
      <button className="flex min-h-11 min-w-0 items-center gap-1 rounded-control text-left font-mono text-15 hover:text-leaf" onClick={copy} type="button">
        <span className="sr-only">{`Copy ${label.toLowerCase()} `}</span>
        <span className="break-all">{hash}</span>
        {copied ? <CheckIcon className="size-4 text-leaf" /> : <CopyIcon className="size-4 text-muted" />}
      </button>
      <span aria-live="polite" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </span>
  );
}
