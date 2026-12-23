"use client";

import type { Asset } from "@azara/protocol/api";
import { Amount } from "@/components/ui/amount.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import { CheckIcon, CrossIcon } from "@/components/ui/icons.tsx";
import { Moment } from "@/components/ui/moment.tsx";
import { withChecksums } from "@/lib/address.ts";
import { amountText, countText, shortHex } from "@/lib/format.ts";
import type { Comparison } from "@/lib/recompute/compare.ts";
import { VALUE_NAMES } from "@/lib/recompute/words.ts";

type Props = {
  comparisons: readonly Comparison[];
  /** Null when nobody knows the decimals. Then amounts stay in the smallest unit. */
  asset: Asset | null;
};

export function ComparisonTable({ comparisons, asset }: Props) {
  return (
    <DataTable
      caption="Values on chain and in this browser"
      columns={[
        { header: "Value", isTitle: true, cell: ({ value }) => <span className="font-medium whitespace-nowrap">{VALUE_NAMES[value]}</span> },
        { header: "On chain", cell: (row) => <Shown asset={asset} row={row} text={row.onChain} /> },
        { header: "In your browser", cell: (row) => <Shown asset={asset} row={row} text={row.computed} /> },
        {
          header: "Result",
          cell: (row) =>
            isSame(row) ? (
              <span className="inline-flex items-baseline gap-1 whitespace-nowrap text-leaf">
                <CheckIcon className="size-4 self-center" />
                Same
              </span>
            ) : (
              <span className="inline-flex items-baseline gap-1 font-medium whitespace-nowrap text-danger">
                <CrossIcon className="size-4 self-center" />
                Different
              </span>
            ),
        },
      ]}
      rowKey={({ value }) => value}
      rows={comparisons}
    />
  );
}

const isSame = ({ onChain, computed }: Comparison) => onChain === computed;

/** A changed ledger can name a time that no calendar has. */
const YEAR_10000 = 253_402_300_800;

/** One side of a row. */
function Shown({ row, text, asset }: { row: Comparison; text: string; asset: Asset | null }) {
  switch (row.value) {
    case "hash":
    case "root":
    case "policy":
    case "distributor":
      return (
        <span className="font-mono whitespace-nowrap" title={withChecksums(text)}>
          {shortHex(withChecksums(text))}
        </span>
      );
    case "total":
      if (asset === null) return text;
      // Two amounts that differ may only do so in their last digits.
      return isSame(row) ? <Amount asset={asset} isCompact value={text} /> : `${amountText(text, asset.decimals).exact} ${asset.symbol}`;
    case "recipients":
      return countText(Number(text));
    case "start":
    case "end":
      return Number(text) < YEAR_10000 ? <Moment at={Number(text)} /> : text;
    case "chain":
    case "epoch":
      return text;
  }
}
