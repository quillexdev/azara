import type { Policy } from "@azara/protocol";
import type { Asset, Recipients } from "@azara/protocol/api";
import type { ReactNode } from "react";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { DiffTable } from "@/components/ui/diff-table.tsx";
import type { DiffRow } from "@/components/ui/diff-table.tsx";
import { Disclosure } from "@/components/ui/disclosure.tsx";
import { withChecksum } from "@/lib/address.ts";
import { countOf, countText, durationText } from "@/lib/format.ts";
import { changedExclusions, changedShares, excludedOf } from "./policy-changes.ts";
import type { AccountChange } from "./policy-changes.ts";
import { recipientsText } from "./policy-text.ts";

type Rules = { policy: Policy; recipients: Recipients };

type Props = {
  before: Rules;
  after: Rules;
  asset: Asset;
  /** The new rules count already. */
  isDone?: boolean;
};

/** New rules can differ for hundreds of addresses. These are enough to see what it is about. */
const SHOWN = 10;

const UPCOMING = { caption: "Rules now and after the change", heads: { beforeLabel: "Now", afterLabel: "After the change" }, verb: "change" };
const DONE = { caption: "Rules before the change and now", heads: { beforeLabel: "Before", afterLabel: "Now" }, verb: "changed" };

/** What a scheduled policy changes, rule by rule and address by address. Both sets of rules pay out the same asset. */
export function PolicyDiff({ before, after, asset, isDone = false }: Props) {
  const { caption, heads, verb } = isDone ? DONE : UPCOMING;
  const shares = changedShares(before.policy, after.policy);
  const excluded = changedExclusions(before.policy, after.policy);
  return (
    <div className="grid w-full grid-cols-1 gap-8">
      <DiffTable {...heads} caption={caption} rows={rowsOf(before, after, { asset, isDone, hasOtherShares: shares.length > 0 })} />
      <AccountChanges
        changes={shares}
        heads={heads}
        label="Recipient"
        title={`Shares that ${verb}${shares.length > SHOWN ? " the most" : ""}`}
        titleOfAll={`All shares that ${verb}`}
      />
      <AccountChanges
        changes={excluded}
        heads={heads}
        label="Address"
        title={`Excluded addresses that ${verb}`}
        titleOfAll={`All excluded addresses that ${verb}`}
      />
    </div>
  );
}

function rowsOf(before: Rules, after: Rules, { asset, isDone, hasOtherShares }: { asset: Asset; isDone: boolean; hasOtherShares: boolean }): DiffRow[] {
  const [old, next] = [before.policy, after.policy];
  const [was, is] = isDone ? ["before the change", "now"] : ["now", "after the change"];
  const row = (label: string, hasChanged: boolean, show: (rules: Rules, when: string) => ReactNode): DiffRow => ({
    label, hasChanged, before: show(before, was), after: show(after, is),
  });
  return [
    row("Recipients", tokenOf(old) !== tokenOf(next), (rules, when) => <Payees {...rules} when={when} />),
    row("Shares", hasOtherShares, ({ policy }) =>
      policy.mode === "holders-twab" ? "By average balance" : countOf(policy.shares.length, "address", "addresses"),
    ),
    row("Excluded addresses", excludedOf(old).join() !== excludedOf(next).join(), ({ policy }) => {
      const count = excludedOf(policy).length;
      return count === 0 ? "None" : countText(count);
    }),
    row("Period", old.periodSeconds !== next.periodSeconds, ({ policy }) => durationText(Number(policy.periodSeconds))),
    row("Minimum pool", old.minPool !== next.minPool, ({ policy }) => <Amount asset={asset} value={policy.minPool} />),
    row("Minimum payout", old.minAmount !== next.minAmount, ({ policy }) => <Amount asset={asset} value={policy.minAmount} />),
  ];
}

const tokenOf = (policy: Policy) => (policy.mode === "holders-twab" ? policy.token : null);

/** Anybody can call a token like another one, and find an address that looks the same in short. So it stands there in full. */
function Payees({ policy, recipients, when }: Rules & { when: string }) {
  const token = tokenOf(policy);
  return (
    <>
      {recipientsText(recipients)}
      {token !== null && <div><AddressChip address={token} isFull label={`Token ${when}`} /></div>}
    </>
  );
}

type AccountProps = {
  title: string;
  titleOfAll: string;
  /** What an address is in this table. */
  label: string;
  heads: { beforeLabel: string; afterLabel: string };
  changes: readonly AccountChange[];
};

function AccountChanges({ title, titleOfAll, label, heads, changes }: AccountProps) {
  if (changes.length === 0) return null;
  const table = { ...heads, isAllChanged: true, itemLabel: label };
  const more = changes.length - SHOWN;
  return (
    <div className="grid grid-cols-1 gap-2">
      <DiffTable
        {...table}
        caption={title}
        hasTitle
        rows={changes.slice(0, SHOWN).map((change) => rowOf(change, <AddressChip address={change.account} isFull label={label} />))}
      />
      {more > 0 && (
        <div>
          <p className="text-15 text-muted">{countOf(more, "more address differs", "more addresses differ")}.</p>
          <Disclosure summary={`Show all ${countText(changes.length)} addresses`}>
            {/* Every digit as text, so that the search of the browser finds it. A thousand buttons would make the page slow. */}
            <DiffTable
              {...table}
              caption={titleOfAll}
              rows={changes.map((change) => rowOf(change, <span className="font-mono font-normal break-all">{withChecksum(change.account)}</span>))}
            />
          </Disclosure>
        </div>
      )}
    </div>
  );
}

const rowOf = ({ account, before, after }: AccountChange, content: ReactNode): DiffRow => ({ label: account, content, before, after, hasChanged: true });
