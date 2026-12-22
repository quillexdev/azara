import type { Address } from "@azara/protocol";
import type { Asset, EpochsResponse } from "@azara/protocol/api";
import Link from "next/link";
import { EpochStatus } from "@/components/domain/statuses.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import { countOf, countText, percentText, periodText } from "@/lib/format.ts";
import { epochPage } from "@/lib/pages.ts";

type Item = EpochsResponse["items"][number];

type Props = {
  distributor: Address;
  asset: Asset;
  epochs: readonly Item[];
};

export function EpochTable({ distributor, asset, epochs }: Props) {
  return (
    <DataTable
      caption="Epochs"
      columns={[
        {
          header: "Epoch",
          isTitle: true,
          cell: ({ id }) => (
            <Link className="text-link inline-flex min-h-11 min-w-11 items-center font-medium" href={epochPage(distributor, id)} prefetch={false}>
              <span className="sm:sr-only">Epoch&nbsp;</span>
              {id}
            </Link>
          ),
        },
        { header: "Status", cell: ({ status }) => <EpochStatus status={status} /> },
        { header: "Period", cell: (item) => <Period {...item} /> },
        { header: "Pool", isNumber: true, cell: ({ pool }) => <Amount asset={asset} isCompact value={pool} /> },
        { header: "Recipients", isNumber: true, cell: ({ recipients }) => countText(recipients) },
        { header: "Claimed", isNumber: true, cell: claimedText },
      ]}
      rowKey={({ id }) => id}
      rows={epochs}
    />
  );
}

function Period({ periodStart, periodEnd, periodsCovered }: Item) {
  return (
    <>
      {periodText(periodStart, periodEnd)}
      {periodsCovered > 1 && <span className="block text-13 text-muted">covers {countOf(periodsCovered, "period")}</span>}
    </>
  );
}

function claimedText({ status, claimed, total }: Item): string {
  switch (status) {
    case "proposed":
    case "stale":
    case "review":
      return "Not open yet";
    case "cancelled":
      return "Never opened";
    case "open":
    case "ended":
    case "closed":
      return percentText(BigInt(claimed), BigInt(total));
  }
}
