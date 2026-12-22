"use client";

import type { Asset } from "@azara/protocol/api";
import { CheckIcon, CrossIcon } from "@/components/ui/icons.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import { amountText, countText, dateText, shortHex } from "@/lib/format.ts";
import type { Comparison, Value } from "@/lib/recompute/compare.ts";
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
        { header: "Value", isTitle: true, cell: ({ value }) => <span className="font-medium">{VALUE_NAMES[value]}</span> },
        { header: "On chain", cell: ({ value, onChain }) => <Shown asset={asset} text={onChain} value={value} /> },
        { header: "In your browser", cell: ({ value, computed }) => <Shown asset={asset} text={computed} value={value} /> },
        {
          header: "Result",
          cell: ({ onChain, computed }) =>
            onChain === computed ? (
              <span className="inline-flex items-center gap-1 text-leaf">
                <CheckIcon className="size-4" />
                Same
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-medium text-danger">
                <CrossIcon className="size-4" />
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

function Shown({ value, text, asset }: { value: Value; text: string; asset: Asset | null }) {
  switch (value) {
    case "hash":
    case "root":
    case "policy":
    case "distributor":
      return (
        <span className="font-mono" title={text}>
          {shortHex(text)}
        </span>
      );
    case "total":
      return asset === null ? text : `${amountText(text, asset.decimals).exact} ${asset.symbol}`;
    case "recipients":
      return countText(Number(text));
    case "start":
    case "end":
      return dateText(Number(text));
    case "chain":
    case "epoch":
      return text;
  }
}
