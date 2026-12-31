"use client";

import type { DistributorResponse } from "@azara/protocol/api";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { bpsText } from "@/lib/format.ts";
import { NETWORK } from "@/lib/network.ts";
import { useSite } from "@/lib/use-site.ts";
import { splitterForFunds } from "./own-splitter.ts";

type Props = { distributor: Pick<DistributorResponse, "asset" | "createdTx" | "splitters"> };

/**
 * What somebody has to know before they use `CopyFundingAddress`, which stands right above. When the
 * issuer shares only a part, the address for that is the one of the splitter.
 */
export function FundingNotes({ distributor }: Props) {
  const { transactionsOff } = useSite();
  const { symbol } = distributor.asset;
  // Like the button, it hands out no address while the site and its server disagree.
  const splitter = transactionsOff === null ? splitterForFunds(distributor) : null;
  return (
    <>
      {splitter !== null && (
        <div className="grid justify-items-start">
          <p className="max-w-measure wrap-anywhere">
            All {symbol} sent here goes to the recipients. To share only {bpsText(splitter.shareBps)}, send it to the splitter instead:
          </p>
          <AddressChip address={splitter.address} label="Splitter" />
        </div>
      )}
      <p className="max-w-measure text-15 text-muted wrap-anywhere">
        {splitter === null ? `Fund this address only with ${symbol} on ${NETWORK}.` : `Send only ${symbol} on ${NETWORK} to these two addresses.`}{" "}
        Other tokens are never paid out, and {symbol} can&apos;t be taken back.
      </p>
    </>
  );
}
