import type { Asset, FundingsResponse } from "@azara/protocol/api";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import type { Column } from "@/components/ui/data-table.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { Moment } from "@/components/ui/moment.tsx";
import { explorer, settings } from "@/lib/config.ts";
import { bpsText } from "@/lib/format.ts";

type Item = FundingsResponse["items"][number];

/** Without an explorer there is nothing to link to. */
function transactionColumn(): Column<Item>[] {
  if (settings.explorerUrl === null) return [];
  return [
    {
      header: "Transaction",
      isNumber: true,
      cell: ({ txHash }) => (
        <ExternalLink className="inline-flex min-h-11 items-center" href={explorer.transaction(txHash) ?? ""}>
          View
        </ExternalLink>
      ),
    },
  ];
}

export function FundingTable({ asset, fundings }: { asset: Asset; fundings: readonly Item[] }) {
  return (
    <DataTable
      caption="Funds that arrived"
      columns={[
        { header: "Arrived", isTitle: true, cell: ({ at }) => <Moment at={at} /> },
        {
          header: "From",
          cell: ({ from, splitter }) => (
            <span className="inline-flex flex-wrap items-center gap-x-3 max-sm:justify-end">
              <AddressChip address={from} label={splitter === null ? "Sender" : "Splitter"} />
              {splitter !== null && <span className="text-muted">Fixed {bpsText(splitter.shareBps)} share</span>}
            </span>
          ),
        },
        { header: "Amount", isNumber: true, cell: ({ amount }) => <Amount asset={asset} isCompact value={amount} /> },
        ...transactionColumn(),
      ]}
      rowKey={({ txHash, logIndex }) => `${txHash} ${logIndex}`}
      rows={fundings}
    />
  );
}
