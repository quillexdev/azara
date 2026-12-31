"use client";

import type { Address } from "@azara/protocol";
import { useState } from "react";
import type { SyntheticEvent } from "react";
import { SendButton } from "@/components/domain/send-button.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Field, focusFirstError, Input } from "@/components/ui/field.tsx";
import { readRecipient, shortAddress } from "@/lib/address.ts";
import type { AddressReading } from "@/lib/address.ts";
import { payoutKey } from "@/lib/claims/payouts.ts";
import type { Payout } from "@/lib/claims/payouts.ts";
import { useTransaction } from "@/lib/use-transaction.ts";
import { useWallet } from "@/lib/wallet.ts";
import type { Settle } from "./use-claims.ts";

type Props = { account: Address; payout: Payout; onClaimed: Settle };

/** For a recipient that can't receive the asset itself, for example a contract that rejects ETH. */
export function ClaimElsewhere({ account, payout, onClaimed }: Props) {
  const { address: wallet } = useWallet();
  const { state, isBusy, send } = useTransaction();
  const [isOpen, setIsOpen] = useState(false);
  const [text, setText] = useState("");
  const [isChecked, setIsChecked] = useState(false);
  if (wallet !== account) {
    return (
      <p className="text-muted">
        Only the recipient itself can do that. Connect <span className="font-mono text-[0.88em] whitespace-nowrap">{shortAddress(account)}</span> to
        choose another address.
      </p>
    );
  }

  const { distributor, distributorName, epochId, asset, amount, proof } = payout;
  const { address: receiver, problem } = readReceiver(text, payout, account);
  const claim = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setIsChecked(true);
    if (receiver === null || proof === null) {
      requestAnimationFrame(() => { focusFirstError(form); });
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
            {distributorName} <span className="font-mono text-15 whitespace-nowrap">{shortAddress(distributor)}</span> owes you{" "}
            <Amount asset={asset} value={amount} /> for epoch {epochId}. All of it goes to the address you enter here. Nobody can take that back.
          </p>
          <Field error={isChecked ? problem : null} label="Receiving address">
            {(control) => (
              <Input
                {...control}
                isMono
                onChange={(event) => { setText(event.target.value); setIsChecked(false); }}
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

function readReceiver(text: string, { distributor }: Payout, account: Address): AddressReading {
  const reading = readRecipient(text);
  const refuse = (problem: string) => ({ address: null, problem });
  if (reading.address === distributor) return refuse("This is the distributor itself. Enter another address.");
  if (reading.address === account) return refuse("This is the address that rejected the transfer. Enter another one.");
  return reading;
}
