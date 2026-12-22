"use client";

import type { Address } from "@azara/protocol";
import type { Asset } from "@azara/protocol/api";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { SyntheticEvent } from "react";
import { SendButton } from "@/components/domain/send-button.tsx";
import { TransactionStatus } from "@/components/domain/transaction-status.tsx";
import { Field, focusFirstError, Input } from "@/components/ui/field.tsx";
import { readPayment } from "@/lib/amount.ts";
import { notEnoughText } from "@/lib/errors.ts";
import { amountText } from "@/lib/format.ts";
import { useSite } from "@/lib/use-site.ts";
import { useTransaction } from "@/lib/use-transaction.ts";
import { useWallet } from "@/lib/wallet.ts";

/** Sends the payout asset from the connected wallet to a new distributor, or to its splitter. */
export function FirstFunds({ target, asset }: { target: Address; asset: Asset }) {
  const { address: wallet } = useWallet();
  const { transactionsOff } = useSite();
  const { state, isBusy, send } = useTransaction();
  const [text, setText] = useState("");
  const [isChecked, setIsChecked] = useState(false);
  const { data, refetch } = useQuery({
    queryKey: ["balance", asset.address, wallet],
    queryFn: async () => {
      const [{ publicClient }, { balanceOf }] = await Promise.all([import("@/lib/chain.ts"), import("./funds.ts")]);
      return wallet === null ? null : await balanceOf(publicClient, asset.address, wallet);
    },
    enabled: wallet !== null && transactionsOff === null,
  });

  const balance = data ?? null;
  const { amount, problem: typo } = readPayment(text, asset.decimals);
  const isTooMuch = amount !== null && balance !== null && amount > balance;
  const problem = isTooMuch ? notEnoughText(amountText(amount, asset.decimals).exact, asset.symbol) : typo;
  const fund = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (amount === null || problem !== null) {
      setIsChecked(true);
      requestAnimationFrame(() => { focusFirstError(form); });
      return;
    }
    const { transferOf } = await import("./funds.ts");
    const receipt = await send(transferOf(asset.address, target, amount), { done: `Sent ${amountText(amount, asset.decimals).short} ${asset.symbol}` });
    if (receipt === null) return;
    setText("");
    setIsChecked(false);
    void refetch();
  };

  return (
    <form className="grid max-w-measure gap-4" noValidate onSubmit={(event) => void fund(event)}>
      <Field
        error={isChecked ? problem : null}
        help={balance === null ? "Try a small amount first." : `Try a small amount first. This wallet holds ${amountText(balance, asset.decimals).short} ${asset.symbol}.`}
        label="Amount"
      >
        {(control) => (
          <Input {...control} inputMode="decimal" onChange={(event) => { setText(event.target.value); setIsChecked(false); }} suffix={asset.symbol} value={text} />
        )}
      </Field>
      <SendButton isLoading={isBusy} type="submit">Send first funds</SendButton>
      <TransactionStatus className="empty:hidden" state={state} />
    </form>
  );
}
