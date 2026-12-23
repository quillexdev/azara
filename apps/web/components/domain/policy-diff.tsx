import type { Policy } from "@azara/protocol";
import type { Asset, Recipients } from "@azara/protocol/api";
import { Amount } from "@/components/ui/amount.tsx";
import { DiffTable } from "@/components/ui/diff-table.tsx";
import type { DiffRow } from "@/components/ui/diff-table.tsx";
import { countOf, countText, durationText } from "@/lib/format.ts";
import { recipientsText } from "./policy-text.ts";

type Rules = { policy: Policy; recipients: Recipients };

type Props = {
  before: Rules;
  after: Rules;
  asset: Asset;
  /** The new rules count already. */
  isDone?: boolean;
};

/** What a scheduled policy changes, rule by rule. Both sets of rules pay out the same asset. */
export function PolicyDiff({ before, after, asset, isDone = false }: Props) {
  const labels = isDone
    ? { caption: "Rules before the change and now", beforeLabel: "Before", afterLabel: "Now" }
    : { caption: "Rules now and after the change" };
  return <DiffTable {...labels} rows={rowsOf(before, after, asset)} />;
}

function rowsOf(before: Rules, after: Rules, asset: Asset): DiffRow[] {
  const row = (label: string, compare: (policy: Policy) => string, show: (rules: Rules) => DiffRow["before"]): DiffRow => ({
    label,
    before: show(before),
    after: show(after),
    hasChanged: compare(before.policy) !== compare(after.policy),
  });
  return [
    row("Recipients", (policy) => (policy.mode === "holders-twab" ? policy.token : "fixed"), ({ recipients }) =>
      recipientsText(recipients),
    ),
    row("Shares", sharesKey, ({ policy }) => sharesText(policy)),
    row("Excluded addresses", excludedKey, ({ policy }) =>
      policy.mode === "holders-twab" ? countText(policy.exclude.length) : "None",
    ),
    row("Period", (policy) => policy.periodSeconds, ({ policy }) => durationText(Number(policy.periodSeconds))),
    row("Minimum pool", (policy) => policy.minPool, ({ policy }) => <Amount asset={asset} value={policy.minPool} />),
    row("Minimum payout", (policy) => policy.minAmount, ({ policy }) => <Amount asset={asset} value={policy.minAmount} />),
  ];
}

function sharesText(policy: Policy): string {
  return policy.mode === "holders-twab" ? "By average balance" : countOf(policy.shares.length, "address", "addresses");
}

function sharesKey(policy: Policy): string {
  return policy.mode === "holders-twab" ? policy.mode : policy.shares.map(({ account, share }) => `${account}:${share}`).join();
}

function excludedKey(policy: Policy): string {
  return policy.mode === "holders-twab" ? policy.exclude.join() : "";
}
