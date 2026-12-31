"use client";

import type { Address, Hex } from "@azara/protocol";
import { useState } from "react";
import type { ReactNode } from "react";
import { SendButton } from "@/components/domain/send-button.tsx";
import { TransactionLink, TransactionStatus } from "@/components/domain/transaction-status.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { shortAddress, withChecksum } from "@/lib/address.ts";
import { byExpiry, CLAIMS_PER_TRANSACTION, countDistributors, payoutKey, totalsOf } from "@/lib/claims/payouts.ts";
import type { Payout } from "@/lib/claims/payouts.ts";
import { aboutGas, explainError } from "@/lib/errors.ts";
import { amountText, countOf, countText, dateText } from "@/lib/format.ts";
import { useKeptFocus } from "@/lib/use-kept-focus.ts";
import { useSite } from "@/lib/use-site.ts";
import { useWallet } from "@/lib/wallet.ts";
import { PayoutTable, UncheckedToken } from "./payout-table.tsx";
import { useClaims } from "./use-claims.ts";
import type { Settle } from "./use-claims.ts";

type Props = {
  account: Address;
  asOf: number;
  /** All that the API says can be claimed. */
  payouts: readonly Payout[];
  /** What is paid already. */
  claimed: readonly Payout[];
  /** When the next payout opens. Null when none is on its way. */
  opensNext: number | null;
  onClaimed: Settle;
};

const ROWS_AT_FIRST = 10;
const ETH_DECIMALS = 18;

/** What can be claimed right now, what that costs, and the one button that does it. */
export function ClaimPanel({ account, asOf, payouts, claimed, opensNext, onClaimed }: Props) {
  const { address: wallet } = useWallet();
  const { transactionsOff } = useSite();
  const { checked, checkError, checkAgain, claimAll, isClaiming, progress, failed, state } = useClaims(account, payouts, onClaimed);
  const [showsAll, setShowsAll] = useState(false);
  const { heading, onFocus } = useKeptFocus();

  const refusals = new Map(checked?.refused.map(({ payout, explanation }) => [payoutKey(payout), explanation]));
  const isRefused = (payout: Payout) => refusals.has(payoutKey(payout));
  const ready = payouts.filter((payout) => !isRefused(payout));
  const isAnyReady = ready.length > 0;
  // What needs attention comes first, or it would hide behind the button for more rows.
  const rows = [...payouts.filter(isRefused), ...byExpiry(ready)];
  const transactions = Math.ceil(ready.length / CLAIMS_PER_TRANSACTION);
  const isChecking = transactionsOff === null && checked === undefined && checkError === null;
  const paidBy = new Map(claimed.map((payout) => [payoutKey(payout), payout.claim?.txHash ?? null]));
  // What the recipient has sent to another address since then is no failure any more.
  const missed = failed.filter(({ payout, explanation }) => explanation.action !== "claim-to" || !paidBy.has(payoutKey(payout)));

  return (
    <section className="grid grid-cols-1 gap-6" onFocus={onFocus}>
      <h2 className="text-21 focus-visible:outline-none" ref={heading} tabIndex={-1}>Ready to claim</h2>
      {/* The elements around the status stay when the last payout goes, or nobody would read out how its claim ended. */}
      <div
        className={isAnyReady
          ? "grid grid-cols-1 items-start gap-x-12 gap-y-6 md:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] md:grid-rows-[auto_1fr]"
          : "contents"}
      >
        {isAnyReady && (
          <>
            {/* The one place for yellow: money that is waiting. */}
            <ul className="grid gap-2 border-l-4 border-blossom pl-6">
              {totalsOf(ready).map(({ asset, amount }) => (
                <li key={asset.address}>
                  <Amount asset={asset} className="text-28 font-bold sm:text-38" value={amount} />
                  <UncheckedToken asset={asset} />
                </li>
              ))}
            </ul>
            <dl className="grid gap-3 border-t border-line pt-4 md:row-span-2 md:border-t-0 md:pt-0">
              <Fact label="Payouts">{countText(ready.length)} from {countOf(countDistributors(ready), "distributor")}</Fact>
              <Fact label="Recipient">
                {wallet === account ? "Your wallet" : (
                  <>You pay the gas. The funds go to <span className="inline-block font-mono text-15 break-all">{withChecksum(account)}.</span></>
                )}
              </Fact>
              {transactionsOff === null && checkError === null && (
                <Fact label="Gas">{checked === undefined ? <Skeleton className="mt-1 h-5 w-32" /> : gasFact(checked.cost)}</Fact>
              )}
            </dl>
          </>
        )}
        <div className={isAnyReady ? "grid grid-cols-1 justify-items-start gap-4" : "contents"}>
          {isAnyReady && (
            <>
              <SendButton isLoading={isClaiming || isChecking} onClick={() => void claimAll()}>
                {ready.length === 1 ? "Claim all" : `Claim all ${countText(ready.length)} payouts`}
              </SendButton>
              {transactions > 1 && <p className="text-muted">This takes {countText(transactions)} transactions.</p>}
              {checkError !== null && <ErrorState explanation={explainError(checkError)} onRetry={checkAgain} />}
            </>
          )}
          {/* The table below says what to do about payouts that can't be claimed like this. */}
          {rows.length === 0 && (
            <p className="border-y border-line py-6">
              <span className="block max-w-measure">Nothing to claim right now.{opensNext !== null && ` The next payout opens ${dateText(opensNext)}.`}</span>
            </p>
          )}
          {isClaiming && progress.of > 1 && <p className="font-medium">Transaction {progress.transaction} of {progress.of}</p>}
          <TransactionStatus state={state} />
          {missed.length > 0 && (
            <div className="grid gap-2" role="alert">
              <p className="font-medium">{countOf(missed.length, "payout")} didn&apos;t go through:</p>
              <ul className="grid gap-1">
                {missed.map(({ payout, explanation }) => (
                  <li className="wrap-anywhere" key={payoutKey(payout)}>
                    {payout.distributorName ?? <span className="font-mono text-15 whitespace-nowrap">{shortAddress(payout.distributor)}</span>}, epoch{" "}
                    {payout.epochId}: {explanation.text}{" "}
                    <PaidBy hash={paidBy.get(payoutKey(payout))} />
                    {payout.distributorName !== null && <span className="block font-mono text-13 text-muted">{shortAddress(payout.distributor)}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
      {rows.length > 0 && (
        <PayoutTable
          Elsewhere={checked?.ClaimElsewhere}
          account={account}
          asOf={asOf}
          caption="Ready to claim"
          more={showsAll || rows.length <= ROWS_AT_FIRST ? null : {
            label: `Show all ${countText(rows.length)} payouts`, isLoading: false, load: () => { setShowsAll(true); },
          }}
          onClaimed={onClaimed}
          payouts={showsAll ? rows : rows.slice(0, ROWS_AT_FIRST)}
          refusals={refusals}
        />
      )}
    </section>
  );
}

/**
 * The transaction of somebody else, which the API names some seconds later. Its room is there from the start, so that
 * nothing moves then, and the words around it aren't read out once more. Undefined when nobody has claimed the payout.
 */
function PaidBy({ hash }: { hash: Hex | null | undefined }) {
  if (hash === undefined) return null;
  return (
    <span aria-live="off" className={hash === null ? "invisible" : undefined}>
      <TransactionLink hash={hash ?? "0x"} />
    </span>
  );
}

function gasFact(cost: bigint | null): string {
  if (cost === null) return "Your wallet shows it";
  const text = aboutGas(amountText(cost, ETH_DECIMALS).short);
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-4">
      <dt className="text-muted">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
