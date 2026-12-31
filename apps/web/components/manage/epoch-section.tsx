"use client";

import type { DistributorResponse, EpochState } from "@azara/protocol/api";
import { useState } from "react";
import { EpochStatus } from "@/components/domain/statuses.tsx";
import { SendButton } from "@/components/domain/send-button.tsx";
import { TransactionStatus } from "@/components/domain/transaction-status.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { api } from "@/lib/api.ts";
import { amountText, dateText, periodText } from "@/lib/format.ts";
import { HOLD_TEXT } from "@/lib/hold-text.ts";
import { Action, loadCalls } from "./action.tsx";
import { stoppable } from "./catch-up.ts";
import type { LatestEpoch, OnChain } from "./on-chain.ts";
import { PeriodEndLine } from "./period-end-line.tsx";
import { Section } from "./section.tsx";
import { newDeadline, retryMessage } from "./signed.ts";
import { useSigned } from "./use-signed.ts";

type Props = { distributor: DistributorResponse; onChain: OnChain; onChanged: () => void };

/** The epoch that hasn't opened for claims yet, or the period that waits for the issuer. */
export function EpochSection({ distributor, onChain, onChanged }: Props) {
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
          <PeriodEndLine distributor={distributor} />
        </>
      )}
    </Section>
  );
}

function Stoppable({ distributor: { address, asset }, epoch, onChanged }: Omit<Props, "onChain"> & { epoch: LatestEpoch }) {
  const [isOpen, setIsOpen] = useState(false);
  const { id, status, total, periodStart, periodEnd } = epoch;
  return (
    <>
      <EpochStatus status={status.toLowerCase() as EpochState} />
      <p className="max-w-measure wrap-anywhere">
        Epoch {id} pays out <Amount asset={asset} value={total} /> for {periodText(periodStart, periodEnd)}. {outlook(epoch)}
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
