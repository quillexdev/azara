"use client";

import type { Hex } from "@azara/protocol";
import { useState } from "react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { AlertIcon, CheckIcon, Spinner } from "@/components/ui/icons.tsx";
import { cx } from "@/lib/classes.ts";
import { explorer } from "@/lib/config.ts";
import { explainError } from "@/lib/errors.ts";
import type { TransactionState } from "@/lib/transaction.ts";
import { switchNetwork } from "@/lib/wallet.ts";

type Props = {
  state: TransactionState;
  /** More help after a failure, for example `Claim to another address`. */
  children?: ReactNode;
  className?: string;
};

/** Says where a transaction is, next to the button that started it, and reads every change out. */
export function TransactionStatus({ state, children, className }: Props) {
  return (
    <div aria-live="polite" className={cx("grid justify-items-start gap-3", className)}>
      <StatusLine state={state} />
      {state.step === "failed" && (
        <div className="grid justify-items-start gap-3 pl-7 empty:hidden">
          {state.explanation.action === "switch-network" && <SwitchNetworkButton />}
          {children}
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
    <p className="flex gap-2">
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
      <p aria-live="polite" className="text-15 text-danger empty:hidden">
        {problem}
      </p>
    </div>
  );
}
