"use client";

import type { TransactionReceipt } from "viem";
import { SendButton } from "@/components/domain/send-button.tsx";
import { TransactionStatus } from "@/components/domain/transaction-status.tsx";
import type { ButtonVariant } from "@/components/ui/button-style.ts";
import { useTransaction } from "@/lib/use-transaction.ts";

type Props = {
  /** The words on the button. */
  children: string;
  /** Builds the call and hands it to `send`. The functions of the contract come from `loadCalls`. */
  run: (send: ReturnType<typeof useTransaction>["send"]) => Promise<TransactionReceipt | null>;
  /** Runs after the transaction has worked. */
  onDone: () => void;
  variant?: ButtonVariant;
};

/** viem comes along with the first click. */
export const loadCalls = () => import("./on-chain.ts");

/** A transaction that needs nothing to be typed, with everything it goes through below the button. */
export function Action({ children, run, onDone, variant = "secondary" }: Props) {
  const { state, isBusy, send } = useTransaction();
  const start = async () => {
    if ((await run(send)) !== null) onDone();
  };
  return (
    <div className="grid justify-items-start gap-3">
      <SendButton isLoading={isBusy} onClick={() => void start()} variant={variant}>{children}</SendButton>
      <TransactionStatus className="empty:hidden" state={state} />
    </div>
  );
}
