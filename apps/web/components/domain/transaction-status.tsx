"use client";

import type { Hex } from "@azara/protocol";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { AlertIcon, CheckIcon, Spinner } from "@/components/ui/icons.tsx";
import { explorer } from "@/lib/config.ts";
import { explainError } from "@/lib/errors.ts";
import type { TransactionState } from "@/lib/transaction.ts";
import { switchNetwork } from "@/lib/wallet.ts";

/**
 * Says where a transaction is, next to the button that started it, and reads every change out. While
 * there is nothing to say it takes no room. It must not be hidden then, or screen readers would miss
 * the first words.
 */
export function TransactionStatus({ state }: { state: TransactionState }) {
  const { step } = state;
  const place = useRef<HTMLDivElement>(null);
  const before = useRef(step);
  useEffect(() => {
    // A page that opens with something to say here doesn't jump to it.
    if (step === before.current) return;
    before.current = step;
    // On a phone the button often stands at the lower edge, and the words below it. What comes in between
    // leaves the page alone, so that nobody who has moved on is pulled back.
    if (step === "checking" || step === "failed") place.current?.scrollIntoView({ block: "nearest" });
  }, [step]);
  return (
    <div aria-live="polite" className="grid scroll-my-4 justify-items-start gap-3 empty:absolute" ref={place}>
      <StatusLine state={state} />
      {state.step === "failed" && state.explanation.action === "switch-network" && (
        <div className="pl-7">
          <SwitchNetworkButton />
        </div>
      )}
    </div>
  );
}

function StatusLine({ state }: { state: TransactionState }) {
  switch (state.step) {
    case "idle":
      return null;
    case "checking":
      return <Line icon={<Spinner className="mt-0.5" />}>Checking the transaction</Line>;
    case "confirming":
      return <Line icon={<Spinner className="mt-0.5" />}>Confirm in your wallet</Line>;
    case "sending":
      return (
        <Line icon={<Spinner className="mt-0.5" />}>
          Sending <TransactionLink hash={state.hash} />
        </Line>
      );
    case "confirmed":
      return (
        <Line icon={<CheckIcon className="mt-0.5 text-leaf" />}>
          Confirmed <TransactionLink hash={state.hash} />
        </Line>
      );
    case "failed":
      return (
        <Line icon={<AlertIcon className="mt-0.5 text-danger" />}>
          {state.explanation.text} <TransactionLink hash={state.hash} />
        </Line>
      );
  }
}

function Line({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className="flex max-w-measure gap-2">
      {icon}
      <span>{children}</span>
    </p>
  );
}

export function TransactionLink({ hash }: { hash: Hex | null }) {
  const url = hash === null ? null : explorer.transaction(hash);
  return url === null ? null : <ExternalLink href={url}>View transaction</ExternalLink>;
}

/** Moves the wallet to the network of this site, and says so when the person declines. */
export function SwitchNetworkButton() {
  const [isSwitching, setIsSwitching] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const change = async () => {
    setIsSwitching(true);
    setProblem(null);
    try {
      await switchNetwork();
    } catch (error) {
      setProblem(explainError(error).text);
    } finally {
      setIsSwitching(false);
    }
  };
  return (
    <div className="grid justify-items-start gap-2">
      <Button isLoading={isSwitching} onClick={() => void change()} variant="secondary">
        Switch network
      </Button>
      <p aria-live="polite" className="text-15 text-danger empty:absolute">
        {problem}
      </p>
    </div>
  );
}
