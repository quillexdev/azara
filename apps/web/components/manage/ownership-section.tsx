"use client";

import type { Address } from "@azara/protocol";
import { useState } from "react";
import type { SyntheticEvent } from "react";
import { SendButton } from "@/components/domain/send-button.tsx";
import { TransactionStatus } from "@/components/domain/transaction-status.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { Field, focusFirstError, Input } from "@/components/ui/field.tsx";
import { readRecipient } from "@/lib/address.ts";
import { shortHex } from "@/lib/format.ts";
import { useTransaction } from "@/lib/use-transaction.ts";
import { Action, loadCalls } from "./action.tsx";
import type { OnChain } from "./on-chain.ts";
import { Section } from "./section.tsx";

type Props = { address: Address; onChain: OnChain; onChanged: () => void };

/** The first of two steps. Nothing changes before the new owner takes the second one. */
export function OwnershipSection({ address, onChain: { owner, pendingOwner }, onChanged }: Props) {
  return (
    <Section title="Ownership">
      {pendingOwner !== null && (
        <>
          <div>
            <p className="max-w-measure">You offered this distributor to the address below. You stay the issuer until it accepts.</p>
            <AddressChip address={pendingOwner} isFull label="Offered to" />
          </div>
          <Action onDone={onChanged} run={async (send) => send((await loadCalls()).offerOwnership(address, null), { done: "Offer taken back" })}>
            Take the offer back
          </Action>
        </>
      )}
      <Offer address={address} hasOffer={pendingOwner !== null} onChanged={onChanged} owner={owner} />
    </Section>
  );
}

function Offer({ address, owner, hasOffer, onChanged }: { address: Address; owner: Address; hasOffer: boolean; onChanged: () => void }) {
  const { state, isBusy, send } = useTransaction();
  const [text, setText] = useState("");
  const [isChecked, setIsChecked] = useState(false);
  const { address: next, problem } = readNewOwner(text, address, owner);

  const offer = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setIsChecked(true);
    if (next === null) {
      requestAnimationFrame(() => { focusFirstError(form); });
      return;
    }
    const { offerOwnership } = await loadCalls();
    if ((await send(offerOwnership(address, next), { done: `Ownership offered to ${shortHex(next)}` })) === null) return;
    setText("");
    setIsChecked(false);
    onChanged();
  };

  return (
    <form className="grid w-full max-w-reading gap-4" noValidate onSubmit={(event) => void offer(event)}>
      <Field
        error={isChecked ? problem : null}
        help={hasOffer
          ? "A new offer replaces the one above."
          : "This address has to accept the offer. From then on only it can stop epochs and schedule changes, and you can't."}
        label="New owner"
      >
        {(control) => (
          <Input {...control} isMono onChange={(event) => { setText(event.target.value); setIsChecked(false); }} placeholder="0x" spellCheck={false} value={text} />
        )}
      </Field>
      <SendButton isLoading={isBusy} type="submit" variant="secondary">Transfer ownership</SendButton>
      <TransactionStatus className="empty:hidden" state={state} />
    </form>
  );
}

function readNewOwner(text: string, distributor: Address, owner: Address) {
  const reading = readRecipient(text);
  const refuse = (problem: string) => ({ address: null, problem });
  if (reading.address === owner) return refuse("This address already owns the distributor.");
  if (reading.address === distributor) return refuse("A distributor can't own itself. Enter another address.");
  return reading;
}

/** The second step, for whoever was offered the ownership. */
export function AcceptSection({ address, onChain: { owner }, onChanged }: Props) {
  return (
    <Section title="Ownership">
      <div>
        <p className="max-w-measure">
          The issuer offers you this distributor. Once you accept, only you can stop its epochs, schedule changes and return other tokens.
        </p>
        <AddressChip address={owner} label="Issuer until then" />
      </div>
      <Action
        onDone={onChanged}
        run={async (send) => send((await loadCalls()).acceptOwnership(address), {
          done: "Ownership accepted", texts: { OwnableUnauthorizedAccount: "The issuer has taken this offer back." },
        })}
        variant="primary"
      >
        Accept ownership
      </Action>
    </Section>
  );
}
