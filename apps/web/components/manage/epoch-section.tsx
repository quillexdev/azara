"use client";

import type { ConfigResponse, DistributorResponse, EpochState } from "@azara/protocol/api";
import { useState } from "react";
import { forecastOf, nextPeriod, NOBODY_TO_PAY, servedBy } from "@/components/distributor/next-epoch.ts";
import { EpochStatus } from "@/components/domain/statuses.tsx";
import { SendButton } from "@/components/domain/send-button.tsx";
import { TransactionStatus } from "@/components/domain/transaction-status.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Link } from "@/components/ui/link.tsx";
import { api } from "@/lib/api.ts";
import { amountText, dateText, periodText } from "@/lib/format.ts";
import { HOLD_TEXT } from "@/lib/hold-text.ts";
import { epochPage } from "@/lib/pages.ts";
import { useNow } from "@/lib/use-now.ts";
import { Action, loadCalls } from "./action.tsx";
import { stoppable } from "./catch-up.ts";
import type { LatestEpoch, OnChain } from "./on-chain.ts";
import { PeriodEndLine } from "./period-end-line.tsx";
import { Section } from "./section.tsx";
import { newDeadline, retryMessage } from "./signed.ts";
import { useSigned } from "./use-signed.ts";

type Props = { distributor: DistributorResponse; onChain: OnChain; config: ConfigResponse; onChanged: () => void };

/** The epoch that hasn't opened for claims yet, or the period that waits for the issuer. */
export function EpochSection({ distributor, onChain, config, onChanged }: Props) {
  const { hold, address } = distributor;
  const epoch = stoppable(onChain);
  return (
    <Section title="Latest epoch">
      {epoch !== null ? (
        <Stoppable distributor={distributor} epoch={epoch} onChanged={onChanged} />
      ) : hold?.code === "CANCELLED_BY_ISSUER" && hold.epochId !== null ? (
        <Again address={address} hold={{ epochId: hold.epochId, periodStart: hold.periodStart }} onChanged={onChanged} />
      ) : (
        <>
          <p className="max-w-measure">
            {hold !== null && `${HOLD_TEXT[hold.code]} `}
            There is nothing to stop right now. You can stop an epoch from its proposal until claims open.
          </p>
          <LastPeriod config={config} distributor={distributor} onChain={onChain} />
          <PeriodEndLine distributor={distributor} />
        </>
      )}
    </Section>
  );
}

/** What becomes of the last period while it has no epoch. */
function LastPeriod({ distributor, config, onChain }: Omit<Props, "onChanged">) {
  const now = useNow();
  const next = forecastOf(distributor, servedBy(distributor, config));
  // For some seconds after a stop, the API still speaks of the period that would have come next.
  if (now === null || next === null || next.periodStart !== onChain.nextPeriodStart) return null;
  const period = nextPeriod(next, now);
  if (period.phase === "preparing") {
    return (
      <p className="max-w-measure">
        The last period ended on {dateText(period.since)}. Its epoch is being prepared, and appears here once it is proposed.
      </p>
    );
  }
  if (period.phase !== "rolling" || next.rolledOver !== "NO_RECIPIENTS") return null;
  return <p className="max-w-measure">The last period ended on {dateText(next.periodEnd)}. {NOBODY_TO_PAY}</p>;
}

type StoppableProps = Pick<Props, "distributor" | "onChanged"> & { epoch: LatestEpoch };

function Stoppable({ distributor: { address, asset, epochCount }, epoch, onChanged }: StoppableProps) {
  const [isOpen, setIsOpen] = useState(false);
  const { id, status, total, periodStart, periodEnd } = epoch;
  const name = `Epoch ${id}`;
  return (
    <>
      <EpochStatus status={status.toLowerCase() as EpochState} />
      <p className="max-w-measure wrap-anywhere">
        {/* The chain knows an epoch some seconds before it has a page. */}
        {id > epochCount ? name : <Link className="text-link" href={epochPage(address, id)}>{name}</Link>}{" "}
        {status === "Stale" ? "was meant to pay out" : "pays out"} <Amount asset={asset} value={total} /> for {periodText(periodStart, periodEnd)}.{" "}
        {outlook(epoch)}
      </p>
      <Button onClick={() => { setIsOpen(true); }} variant="danger">Stop this epoch</Button>
      <Dialog isOpen={isOpen} onClose={() => { setIsOpen(false); }} title={`Stop epoch ${id}?`}>
        <p className="wrap-anywhere">
          This cancels epoch {id}. Its {amountText(total, asset.decimals).exact} {asset.symbol} returns to the pool. You can propose it again later.
        </p>
        <Action
          onDone={() => { setIsOpen(false); onChanged(); }}
          run={async (send) => send((await loadCalls()).cancelEpoch(address, id), {
            done: `Epoch ${id} stopped`, texts: { WrongStatus: "This epoch is open for claims already, or somebody has stopped it." },
          })}
          variant="danger"
        >
          Stop this epoch
        </Action>
      </Dialog>
    </>
  );
}

function outlook({ status, claimableAt }: LatestEpoch): string {
  if (status === "Stale") return "The attester didn't confirm it in time, so it can't open for claims anymore.";
  return claimableAt === null ? "The attester hasn't confirmed it yet." : `Claims open ${dateText(claimableAt)}.`;
}

type AgainProps = { address: DistributorResponse["address"]; hold: { epochId: number; periodStart: number }; onChanged: () => void };

/** Azara leaves a period alone after its epoch was stopped, until the issuer asks for it. */
function Again({ address, hold, onChanged }: AgainProps) {
  const { state, isBusy, sign } = useSigned();
  const proposeAgain = async () => {
    const deadline = newDeadline();
    await sign(
      retryMessage(address, hold, deadline),
      (signature) => api.retryEpoch(address, { periodStart: hold.periodStart, nonce: String(hold.epochId), deadline, signature }),
      "Azara will propose the period again",
    );
    onChanged();
  };
  return (
    <>
      <p className="max-w-measure">
        You stopped epoch {hold.epochId}. Azara doesn&apos;t propose its period again until you ask for it. The new epoch gets the next number, and it
        goes through a review of its own. If you stop the same period more than once, each new proposal takes longer, up to a day.
      </p>
      <div className="grid justify-items-start gap-3">
        <SendButton isLoading={isBusy} onClick={() => void proposeAgain()}>Propose again</SendButton>
        <p className="text-15 text-muted">Your wallet asks for a signature. That costs no gas.</p>
        <TransactionStatus state={state} />
      </div>
    </>
  );
}
