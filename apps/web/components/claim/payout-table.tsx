"use client";

import type { Address } from "@azara/protocol";
import type { Asset } from "@azara/protocol/api";
import Link from "next/link";
import type { ReactNode } from "react";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Countdown } from "@/components/ui/countdown.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { AlertIcon } from "@/components/ui/icons.tsx";
import { isEnding, payoutKey } from "@/lib/claims/payouts.ts";
import type { Payout } from "@/lib/claims/payouts.ts";
import { explorer } from "@/lib/config.ts";
import type { Explanation } from "@/lib/errors.ts";
import { dateText, shortHex } from "@/lib/format.ts";
import { distributorPage, epochPage } from "@/lib/pages.ts";
import { useNow } from "@/lib/use-now.ts";
import { useSite } from "@/lib/use-site.ts";
import { ClaimElsewhere } from "./claim-elsewhere.tsx";
import type { Settle } from "./use-claims.ts";

export type More = { label: string; isLoading: boolean; load: () => void };

type Props = {
  account: Address;
  /** The time on the chain when the API answered. */
  asOf: number;
  caption: string;
  payouts: readonly Payout[];
  /** What the button below the rows adds. Null when these are all. */
  more: More | null;
  /** Why some of them can't be claimed, by the key of the payout. */
  refusals?: ReadonlyMap<string, Explanation>;
  onClaimed?: Settle;
};

/** Payouts of one group. All groups have the same columns, so that they line up. */
export function PayoutTable({ account, asOf, caption, payouts, more, refusals, onClaimed }: Props) {
  return (
    <div className="grid justify-items-start gap-4">
      <DataTable
        caption={caption}
        columns={[
          {
            header: "Distributor",
            isTitle: true,
            cell: (payout) => {
              const refusal = refusals?.get(payoutKey(payout));
              return (
                <div className="grid gap-1">
                  <Link className="flex min-h-11 items-center font-medium hover:text-leaf hover:underline" href={distributorPage(payout.distributor)}>
                    {payout.distributorName ?? <span className="font-mono">{shortHex(payout.distributor)}</span>}
                  </Link>
                  {refusal !== undefined ? (
                    <Refusal explanation={refusal}>
                      {refusal.action === "claim-to" && onClaimed !== undefined && <ClaimElsewhere account={account} onClaimed={onClaimed} payout={payout} />}
                    </Refusal>
                  ) : (
                    <Note account={account} asOf={asOf} payout={payout} />
                  )}
                </div>
              );
            },
          },
          {
            header: "Epoch",
            cell: ({ distributor, epochId }) => (
              <Link className="text-link inline-flex min-h-11 min-w-11 items-center max-sm:justify-end" href={epochPage(distributor, epochId)}>
                <span className="sr-only">Epoch </span>
                {epochId}
              </Link>
            ),
          },
          {
            header: "Amount",
            isNumber: true,
            cell: ({ asset, amount }) => (
              <>
                <Amount asset={asset} isCompact value={amount} />
                <UncheckedToken asset={asset} isShort />
              </>
            ),
          },
          { header: "Status", isNumber: true, cell: (payout) => <Status payout={payout} /> },
        ]}
        rowKey={payoutKey}
        rows={payouts}
      />
      {more !== null && (
        <Button isLoading={more.isLoading} onClick={more.load} variant="secondary">
          {more.label}
        </Button>
      )}
    </div>
  );
}

function Status({ payout }: { payout: Payout }) {
  const now = useNow();
  const { status, claimableAt, expiresAt, claim } = payout;
  switch (status) {
    case "claimable":
      if (expiresAt === null) return "Open";
      if (now === null || !isEnding(payout, now)) return `Claim by ${dateText(expiresAt)}`;
      return <span className="text-warn">{now < expiresAt && "Ends in "}<Countdown doneText="Ended" to={expiresAt} /></span>;
    case "upcoming":
      return claimableAt === null ? "In review" : `Opens ${dateText(claimableAt)}`;
    case "claimed": {
      if (claim === null) return "Claimed";
      const url = explorer.transaction(claim.txHash);
      const text = `Claimed ${dateText(claim.at)}`;
      return url === null ? text : <ExternalLink className="inline-flex min-h-11 items-center" href={url}>{text}</ExternalLink>;
    }
    case "expired":
      return expiresAt === null ? "Expired" : `Expired ${dateText(expiresAt)}`;
  }
}

/** What somebody has to know about a payout beyond its row. It is there from the start, because it moves the rows below. */
function Note({ payout, account, asOf }: { payout: Payout; account: Address; asOf: number }) {
  const { status, expiresAt, claim } = payout;
  if (status === "claimable" && expiresAt !== null && isEnding(payout, asOf)) {
    return <p className="max-w-measure pb-2 text-warn">Claim by {dateText(expiresAt)}. After that, it returns to the distributor&apos;s next pool.</p>;
  }
  if (claim !== null && claim.sentTo !== account) {
    return <p className="flex flex-wrap items-center gap-x-2 text-muted">Sent to <AddressChip address={claim.sentTo} label="Receiver" /></p>;
  }
  return null;
}

function Refusal({ explanation, children }: { explanation: Explanation; children: ReactNode }) {
  return (
    <div className="grid justify-items-start gap-2 pb-3">
      <p className="flex gap-2">
        <AlertIcon className="mt-0.5 size-4 text-danger" />
        <span>{explanation.text}</span>
      </p>
      {children}
    </div>
  );
}

/** Anybody can make a token with a well-known name, so what Azara doesn't know is marked. */
export function UncheckedToken({ asset: { address }, isShort = false }: { asset: Asset; isShort?: boolean }) {
  const { config } = useSite();
  if (config === null || config.assets.some((asset) => asset.address === address)) return null;
  if (isShort) return <span className="block text-13 text-muted">Unchecked token</span>;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-15 text-muted">
      Azara hasn&apos;t checked this token. <AddressChip address={address} label="Token" />
    </p>
  );
}
