"use client";

import type { Address } from "@azara/protocol";
import { Button } from "@/components/ui/button.tsx";
import { CheckIcon, CopyIcon } from "@/components/ui/icons.tsx";
import { withChecksum } from "@/lib/address.ts";
import { useCopy } from "@/lib/use-copy.ts";
import { useSite } from "@/lib/use-site.ts";

/** Funds go to this address for good, so it isn't handed out while the site and its server disagree. */
export function CopyFundingAddress({ address }: { address: Address }) {
  const { transactionsOff } = useSite();
  const { copied, copy } = useCopy(withChecksum(address));
  return (
    <Button disabledReason={transactionsOff} onClick={copy} variant="secondary">
      {copied ? <CheckIcon className="text-leaf" /> : <CopyIcon />}
      Copy funding address
      <span aria-live="polite" className="sr-only">
        {copied ? "Copied" : ""}
      </span>
    </Button>
  );
}
