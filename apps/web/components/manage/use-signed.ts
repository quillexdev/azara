"use client";

import type { Hex } from "@azara/protocol";
import { useState } from "react";
import type { TypedDataDefinition } from "viem";
import { explainError } from "@/lib/errors.ts";
import { showToast } from "@/lib/toasts.ts";
import type { TransactionState } from "@/lib/transaction.ts";
import { signTyped } from "@/lib/wallet.ts";

/** Asks the wallet for a signature and hands it to the API. Nothing is sent to the chain. */
export function useSigned() {
  const [state, setState] = useState<TransactionState>({ step: "idle" });
  const [isBusy, setIsBusy] = useState(false);

  /** Resolves with false after a failure that `state` describes. `done` uses the words of the button. */
  async function sign(message: TypedDataDefinition, save: (signature: Hex) => Promise<unknown>, done: string): Promise<boolean> {
    if (isBusy) return false;
    setIsBusy(true);
    setState({ step: "confirming" });
    try {
      const signature = await signTyped(message);
      setState({ step: "idle" });
      await save(signature.toLowerCase() as Hex);
      showToast({ tone: "done", text: done });
      return true;
    } catch (error) {
      setState({ step: "failed", hash: null, explanation: explainError(error) });
      return false;
    } finally {
      setIsBusy(false);
    }
  }

  return { state, isBusy, sign };
}
