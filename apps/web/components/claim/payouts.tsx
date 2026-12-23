"use client";

import type { Address } from "@azara/protocol";
import type { PayoutStatus } from "@azara/protocol/api";
import { useState } from "react";
import { EmptyState } from "@/components/ui/empty-state.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { SkeletonLines } from "@/components/ui/skeleton.tsx";
import { payoutKey, withClaimed } from "@/lib/claims/payouts.ts";
import type { FirstPages, Payout } from "@/lib/claims/payouts.ts";
import { explainError } from "@/lib/errors.ts";
import type { First } from "@/lib/first-answer.ts";
import { ClaimPanel } from "./claim-panel.tsx";
import { PayoutTable } from "./payout-table.tsx";
import type { Settle } from "./use-claims.ts";
import { usePayouts } from "./use-payouts.ts";

const OTHER_GROUPS = [
  { status: "upcoming", title: "Coming up" }, { status: "claimed", title: "Claimed" }, { status: "expired", title: "Expired" },
] as const satisfies readonly { status: PayoutStatus; title: string }[];

type Props = {
  account: Address;
  /** Null when only the browser knows whose payouts to show. */
  first: First<FirstPages> | null;
};

/** Everything that is owed to one address, and the way to claim it. */
export function Payouts({ account, first }: Props) {
  /** What this visit has seen being claimed. The API hears of it some seconds later. */
  const [claimed, setClaimed] = useState<ReadonlyMap<string, Payout>>(new Map());
  const { groups, asOf, isLoading, error, retry, more } = usePayouts(account, first, claimed);

  const settle: Settle = (payouts, txHash, sentTo = account) => {
    if (payouts.length === 0) return;
    const at = Math.floor(Date.now() / 1_000);
    setClaimed((known) => new Map([
      ...known,
      ...payouts.map((payout) => [payoutKey(payout), { ...payout, status: "claimed", claim: txHash === null ? null : { txHash, sentTo, at } }] as const),
    ]));
  };

  if (error !== null) return <ErrorState explanation={explainError(error)} onRetry={retry} />;
  if (isLoading) return <SkeletonLines count={8} label="Loading payouts" />;
  const shown = withClaimed(groups, claimed);
  if (Object.values(shown).every((payouts) => payouts.length === 0)) {
    return <EmptyState text="Payouts appear here when an epoch that includes this address enters review." title="No payouts for this address yet." />;
  }
  return (
    <div className="grid gap-12">
      <ClaimPanel
        account={account}
        asOf={asOf}
        claimed={shown.claimed}
        onClaimed={settle}
        opensNext={nextOpening(shown.upcoming)}
        payouts={shown.claimable}
      />
      {OTHER_GROUPS.filter(({ status }) => shown[status].length > 0).map(({ status, title }) => (
        <section className="grid gap-4" key={status}>
          <h2 className="text-21">{title}</h2>
          <PayoutTable account={account} asOf={asOf} caption={title} more={more(status)} payouts={shown[status]} />
        </section>
      ))}
    </div>
  );
}

function nextOpening(upcoming: readonly Payout[]): number | null {
  const times = upcoming.flatMap(({ claimableAt }) => (claimableAt === null ? [] : [claimableAt]));
  return times.length === 0 ? null : Math.min(...times);
}
