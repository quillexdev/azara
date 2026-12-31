"use client";

// One transaction from the click to the receipt.
//
//   const { state, send, isBusy } = useTransaction();
//   const claim = () => send(
//     { to: distributor, abi: distributorAbi, functionName: "claim", args: [id, account, amount, proof] },
//     { done: "Claimed 1 payout" },
//   );
//   <SendButton isLoading={isBusy} onClick={() => void claim()} state={state}>Claim 1 payout</SendButton>
import { useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Abi, ContractFunctionName, TransactionReceipt } from "viem";
import { explorer } from "./config.ts";
import { explainError, WalletError } from "./errors.ts";
import { showToast } from "./toasts.ts";
import type { ContractCall, RevertTexts, TransactionState, Transfer } from "./transaction.ts";
import { useSite } from "./use-site.ts";
import { getSender } from "./wallet.ts";

type SendOptions = {
  /** What has been achieved, in the words of the button: `Claimed 3 payouts`. Null when the receipt says that it was nothing. */
  done: ReactNode | ((receipt: TransactionReceipt) => string | null);
  /** Better words for contract errors that mean something special in this call. */
  texts?: RevertTexts;
};

const IDLE: TransactionState = { step: "idle" };
const BUSY: readonly TransactionState["step"][] = ["checking", "confirming", "sending"];

export function useTransaction() {
  const { transactionsOff } = useSite();
  const [state, setState] = useState<TransactionState>(IDLE);
  const isRunning = useRef(false);

  /** Resolves with the receipt, or with null after a failure that `state` describes. */
  async function send<const TAbi extends Abi, TName extends ContractFunctionName<TAbi, "nonpayable" | "payable">>(
    call: ContractCall<TAbi, TName> | Transfer,
    { done, texts }: SendOptions,
  ): Promise<TransactionReceipt | null> {
    if (isRunning.current) return null;
    isRunning.current = true;
    setState({ step: "checking" });
    try {
      if (transactionsOff !== null) throw new WalletError({ text: transactionsOff });
      const [sender, { runTransaction }, { publicClient }] = await Promise.all([
        getSender(),
        import("./transaction.ts"),
        import("./chain.ts"),
      ]);
      const receipt = await runTransaction({ client: publicClient, ...sender, call, texts, onStep: setState });
      const text = typeof done === "function" ? done(receipt) : done;
      if (text !== null) showToast({ tone: "done", text, link: explorerLink(receipt.transactionHash) });
      return receipt;
    } catch (error) {
      if (!(error instanceof WalletError)) console.error("the transaction failed:", error);
      const explanation = explainError(error);
      const hash = error instanceof WalletError ? error.hash : null;
      setState({ step: "failed", hash, explanation });
      // Whoever has left the page in the meantime still gets to know about it.
      if (hash !== null) showToast({ tone: "failed", text: explanation.text, link: explorerLink(hash) });
      return null;
    } finally {
      isRunning.current = false;
    }
  }

  return {
    state,
    isBusy: BUSY.includes(state.step),
    send,
    reset: () => {
      setState(IDLE);
    },
  };
}

function explorerLink(hash: string): { href: string; text: string } | undefined {
  const href = explorer.transaction(hash);
  return href === null ? undefined : { href, text: "View transaction" };
}
