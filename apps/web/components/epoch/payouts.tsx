import type { Asset, EpochResponse, PayoutsResponse } from "@azara/protocol/api";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import type { Column } from "@/components/ui/data-table.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { LeafGlyph } from "@/components/ui/leaf-glyph.tsx";
import { explorer } from "@/lib/config.ts";
import { amountText, dayText, partText, shortHex } from "@/lib/format.ts";

type Item = PayoutsResponse["items"][number];

type Props = {
  epoch: EpochResponse;
  /** The token whose holders get paid. Null for a fixed list, and when its decimals aren't known. */
  token: Asset | null;
  payouts: readonly Item[];
};

export function PayoutTable({ epoch, token, payouts }: Props) {
  return (
    <DataTable
      caption="Payouts, the largest first"
      columns={[
        { header: "Recipient", isTitle: true, cell: ({ account }) => <AddressChip address={account} label="Recipient" /> },
        weightColumn(epoch, token),
        { header: "Amount", isNumber: true, cell: ({ amount }) => <Amount asset={epoch.asset} isCompact value={amount} /> },
        { header: "Claim", isNumber: true, cell: (item) => <Claim payout={item} status={epoch.status} /> },
      ]}
      isWide
      rowKey={({ account }) => account}
      rows={payouts}
    />
  );
}

/**
 * The weight of a holder is the sum of its balances at the end of every block, a number that tells
 * nobody anything. Divided by the blocks it is the average balance. On a fixed list it only means
 * something next to all the others.
 */
function weightColumn({ policy, startBlock, endBlock }: EpochResponse, token: Asset | null): Column<Item> {
  const blocks = BigInt(endBlock) - BigInt(startBlock);
  if (token !== null && blocks > 0n) {
    return {
      header: "Average balance", isNumber: true,
      cell: ({ weight }) => <Amount asset={token} isCompact value={BigInt(weight) / blocks} />,
    };
  }
  if (policy?.mode === "fixed-split") {
    const all = policy.shares.reduce((sum, { share }) => sum + BigInt(share), 0n);
    return { header: "Share", isNumber: true, cell: ({ weight }) => <span title={weight}>{partText(BigInt(weight), all)}</span> };
  }
  return { header: "Weight", isNumber: true, cell: ({ weight }) => <span title={weight}>{amountText(weight, 0).short}</span> };
}

function Claim({ payout: { account, claim }, status }: { payout: Item; status: EpochResponse["status"] }) {
  if (claim === null) {
    return (
      <span className="inline-flex items-baseline gap-1.5 text-muted">
        <LeafGlyph className="self-center" kind={status === "cancelled" ? "cross" : "outline"} />
        {UNCLAIMED[status]}
      </span>
    );
  }
  const url = explorer.transaction(claim.txHash);
  const text = `Claimed ${dayText(claim.at)}`;
  return (
    <span className="inline-flex flex-col items-end">
      <span className="inline-flex items-center gap-1.5">
        <LeafGlyph className="text-leaf" kind="full" />
        {url === null ? text : (
          <ExternalLink className="inline-flex min-h-11 items-center" href={url}>
            {text}
          </ExternalLink>
        )}
      </span>
      {claim.sentTo !== account && <span className="text-13 text-muted">sent to {shortHex(claim.sentTo)}</span>}
    </span>
  );
}

const UNCLAIMED: Record<EpochResponse["status"], string> = {
  proposed: "Not open yet", stale: "Not open yet", review: "Not open yet", open: "Not claimed", ended: "Not claimed", closed: "Not claimed",
  cancelled: "Never opened",
};
