"use client";

import type { Address } from "@azara/protocol";
import { useState } from "react";
import type { SyntheticEvent } from "react";
import { flushSync } from "react-dom";
import { SendButton } from "@/components/domain/send-button.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Field, focusFirstError, Input } from "@/components/ui/field.tsx";
import type { AddressReading } from "@/lib/address.ts";
import { payoutKey } from "@/lib/claims/payouts.ts";
import type { Payout } from "@/lib/claims/payouts.ts";
import { readTyped } from "@/lib/claims/typed.ts";
import { shortHex } from "@/lib/format.ts";
import { useTransaction } from "@/lib/use-transaction.ts";
import { useWallet } from "@/lib/wallet.ts";
import type { Settle } from "./use-claims.ts";

type Props = { account: Address; payout: Payout; onClaimed: Settle };

/** For a recipient that can't receive the asset itself, for example a contract that rejects ETH. */
export function ClaimElsewhere({ account, payout, onClaimed }: Props) {
  const { address: wallet } = useWallet();
  const { state, isBusy: isSending, send } = useTransaction();
  const [isReading, setIsReading] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [text, setText] = useState("");
  /** The text that the last click was about, with what is wrong with it. */
  const [checked, setChecked] = useState<{ text: string; problem: string | null } | null>(null);
  if (wallet !== account) {
    return <p className="text-muted">Only the recipient itself can do that. Connect {shortHex(account)} to choose another address.</p>;
  }

  const { distributor, distributorName, epochId, asset, amount, proof } = payout;
  const isBusy = isReading || isSending;
  const claim = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setIsReading(true);
    const { address: receiver, problem } = await readReceiver(text, payout, account);
    // After waiting, React may render later than the next frame, and only a field that is marked as wrong gets the focus.
    flushSync(() => {
      setIsReading(false);
      setChecked({ text, problem });
    });
    if (receiver === null || proof === null) {
      focusFirstError(form);
      return;
    }
    const { claimTo, claimedIn } = await import("@/lib/claims/claims.ts");
    const receipt = await send(claimTo({ ...payout, proof }, receiver), { done: "Claimed 1 payout" });
    if (receipt === null || !claimedIn(receipt, account).has(payoutKey(payout))) return;
    setIsOpen(false);
    onClaimed([payout], receipt.transactionHash, receiver);
  };

  return (
    <>
      <Button onClick={() => { setIsOpen(true); }} variant="secondary">Claim to another address</Button>
      <Dialog isOpen={isOpen} onClose={() => { setIsOpen(false); }} title="Claim to another address">
        <form className="grid gap-4" noValidate onSubmit={(event) => void claim(event)}>
          <p className="wrap-anywhere">
            {distributorName} <span className="font-mono text-15 whitespace-nowrap">{shortHex(distributor)}</span> owes you{" "}
            <Amount asset={asset} value={amount} /> for epoch {epochId}. All of it goes to the address you enter here. Nobody can take that back.
          </p>
          <Field error={checked?.text === text ? checked.problem : null} label="Receiving address">
            {(control) => (
              <Input
                {...control}
                isMono
                onChange={(event) => { setText(event.target.value); }}
                placeholder="0x"
                readOnly={isBusy}
                spellCheck={false}
                value={text}
              />
            )}
          </Field>
          <SendButton isLoading={isBusy} state={state} type="submit">Claim to this address</SendButton>
        </form>
      </Dialog>
    </>
  );
}

async function readReceiver(text: string, { distributor }: Payout, account: Address): Promise<AddressReading> {
  const reading = await readTyped("readRecipient", text);
  const refuse = (problem: string) => ({ address: null, problem });
  if (reading.address === distributor) return refuse("This is the distributor itself. Enter another address.");
  if (reading.address === account) return refuse("This is the address that rejected the transfer. Enter another one.");
  return reading;
}
