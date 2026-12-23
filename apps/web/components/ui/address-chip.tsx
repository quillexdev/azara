"use client";

import type { Address } from "@azara/protocol";
import { withChecksum } from "@/lib/address.ts";
import { cx } from "@/lib/classes.ts";
import { explorer } from "@/lib/config.ts";
import { shortHex } from "@/lib/format.ts";
import { useCopy } from "@/lib/use-copy.ts";
import { CheckIcon, CopyIcon, ExternalIcon } from "./icons.tsx";

type Props = {
  address: Address;
  /** What the address is, for assistive technology: `Publisher`, `Recipient`. */
  label?: string;
  /** Shows every digit from the start, where the address is the subject of the page. */
  isFull?: boolean;
  className?: string;
};

/**
 * An address that can be copied and looked up. While it has the focus it shows every digit, so
 * whoever copies it also sees what was copied.
 */
export function AddressChip({ address, label = "Address", isFull = false, className }: Props) {
  const whole = withChecksum(address);
  const short = shortHex(whole);
  const { copied, copy } = useCopy(whole);
  const url = explorer.address(address);
  return (
    <span className={cx("group/address inline-flex max-w-full items-center font-mono text-15", className)}>
      <button
        className="flex min-h-11 min-w-0 items-center gap-1 rounded-control text-left hover:text-leaf"
        onClick={copy}
        title={whole}
        type="button"
      >
        <span className="sr-only">{`Copy ${label.toLowerCase()} `}</span>
        {isFull ? (
          <span className="break-all">{whole}</span>
        ) : (
          <>
            <span className="whitespace-nowrap group-focus-within/address:hidden">{short}</span>
            <span className="hidden break-all group-focus-within/address:inline">{whole}</span>
          </>
        )}
        {copied ? <CheckIcon className="size-4 text-leaf" /> : <CopyIcon className="size-4 text-muted" />}
      </button>
      {url !== null && (
        <a
          aria-label={`Open ${label.toLowerCase()} ${short} in the explorer`}
          className="-ml-1 flex size-11 shrink-0 items-center justify-center rounded-control text-muted hover:text-leaf"
          href={url}
          rel="noopener noreferrer"
          target="_blank"
        >
          <ExternalIcon className="size-4" />
        </a>
      )}
      <span aria-live="polite" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </span>
  );
}
