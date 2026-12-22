"use client";

import type { Address } from "@azara/protocol";
import { useState } from "react";
import type { SyntheticEvent } from "react";
import { SendButton } from "@/components/domain/send-button.tsx";
import { TransactionStatus } from "@/components/domain/transaction-status.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { DiffTable } from "@/components/ui/diff-table.tsx";
import { Disclosure } from "@/components/ui/disclosure.tsx";
import { Field, focusFirstError, Input } from "@/components/ui/field.tsx";
import { readRecipient } from "@/lib/address.ts";
import { REVERT_TEXT } from "@/lib/errors.ts";
import { dateText } from "@/lib/format.ts";
import { useNow } from "@/lib/use-now.ts";
import { useTransaction } from "@/lib/use-transaction.ts";
import { Action, loadCalls } from "./action.tsx";
import type { OnChain } from "./on-chain.ts";
import { Section } from "./section.tsx";

type Props = { address: Address; onChain: OnChain; roleDelay: number; onChanged: () => void };

/** Few issuers ever need this, and it ends Azara's service, so the form is one tap away. */
export function OperatorsSection({ address, onChain, roleDelay, onChanged }: Props) {
  const isDue = useIsDue(onChain);
  return (
    <Section title="Advanced">
      {onChain.pendingOperators !== null && (
        <>
          <ScheduledOperators onChain={onChain} />
          <div className="flex flex-wrap items-start gap-3">
            {isDue && <ApplyOperators address={address} onChanged={onChanged} />}
            <Action onDone={onChanged} run={async (send) => send((await loadCalls()).cancelOperators(address), { done: "New operators taken back" })}>
              Take the new operators back
            </Action>
          </div>
        </>
      )}
      <Disclosure summary="Schedule new operators">
        <OperatorsForm address={address} onChain={onChain} onChanged={onChanged} roleDelay={roleDelay} />
      </Disclosure>
    </Section>
  );
}

/** For everybody who isn't the issuer: once the delay is over, anyone can finish the change. */
export function DueOperators({ address, onChain, onChanged }: Pick<Props, "address" | "onChain" | "onChanged">) {
  const isDue = useIsDue(onChain);
  if (!isDue) return null;
  return (
    <Section title="New operators">
      <ScheduledOperators onChain={onChain} />
      <ApplyOperators address={address} onChanged={onChanged} />
    </Section>
  );
}

function useIsDue({ pendingOperators }: OnChain): boolean {
  const now = useNow();
  return pendingOperators !== null && now !== null && now >= pendingOperators.effectiveAt;
}

function ApplyOperators({ address, onChanged }: Pick<Props, "address" | "onChanged">) {
  return (
    <Action
      onDone={onChanged}
      run={async (send) => send((await loadCalls()).applyOperators(address), { done: "New operators in effect" })}
      variant="primary"
    >
      Put the new operators into effect
    </Action>
  );
}

function ScheduledOperators({ onChain }: { onChain: OnChain }) {
  const isDue = useIsDue(onChain);
  const { publisher, attester, pendingOperators } = onChain;
  if (pendingOperators === null) return null;
  const { effectiveAt } = pendingOperators;
  return (
    <div className="grid w-full grid-cols-1 gap-4 border-l-4 border-warn pl-4 sm:pl-6">
      <h3 className="text-17">New operators are scheduled</h3>
      <p className="max-w-measure">
        {isDue ? `Since ${dateText(effectiveAt)}, anyone can` : `From ${dateText(effectiveAt)} on, anyone can`} put the change into effect with one
        transaction. Until somebody does, the old operators stay. Azara&apos;s engines stop serving this distributor after the change.
      </p>
      <DiffTable
        caption="Operators now and after the change"
        rows={[
          { label: "Publisher", before: publisher, after: pendingOperators.publisher },
          { label: "Attester", before: attester, after: pendingOperators.attester },
        ].map(({ label, before, after }) => ({
          label,
          before: <AddressChip address={before} label={`${label} now`} />,
          after: <AddressChip address={after} label={`${label} after the change`} />,
          hasChanged: before !== after,
        }))}
      />
    </div>
  );
}

function OperatorsForm({ address, onChain: { publisher, attester, pendingOperators }, roleDelay, onChanged }: Props) {
  const now = useNow();
  const { state, isBusy, send } = useTransaction();
  const [entries, setEntries] = useState({ publisher: "", attester: "" });
  const [isChecked, setIsChecked] = useState(false);
  const change = (changes: Partial<typeof entries>) => { setEntries({ ...entries, ...changes }); setIsChecked(false); };

  const next = { publisher: readRecipient(entries.publisher), attester: readRecipient(entries.attester) };
  const areSame = next.publisher.address !== null && next.publisher.address === next.attester.address;
  const changeNothing = next.publisher.address === publisher && next.attester.address === attester;
  const problems = {
    publisher: next.publisher.problem,
    attester: areSame ? REVERT_TEXT.InvalidRoles : changeNothing ? "These are the operators that serve it already." : next.attester.problem,
  };

  const schedule = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setIsChecked(true);
    if (problems.publisher !== null || problems.attester !== null || next.publisher.address === null || next.attester.address === null) {
      requestAnimationFrame(() => { focusFirstError(form); });
      return;
    }
    const { scheduleOperators } = await loadCalls();
    if ((await send(scheduleOperators(address, next.publisher.address, next.attester.address), { done: "New operators scheduled" })) === null) return;
    change({ publisher: "", attester: "" });
    onChanged();
  };

  return (
    <form className="grid max-w-reading grid-cols-1 gap-6" noValidate onSubmit={(event) => void schedule(event)}>
      <p className="max-w-measure">
        Azara&apos;s engines stop serving this distributor after the change. You then have to run the software from the repository, or find
        somebody who does. Epochs that are already open aren&apos;t affected.
      </p>
      {(["publisher", "attester"] as const).map((role) => (
        <Field error={isChecked ? problems[role] : null} key={role} label={`New ${role}`}>
          {(control) => (
            <Input {...control} isMono onChange={(event) => { change({ [role]: event.target.value }); }} placeholder="0x" spellCheck={false} value={entries[role]} />
          )}
        </Field>
      ))}
      <p className="max-w-measure">
        {now !== null && `The change can take effect from ${dateText(now + roleDelay)} on. `}
        Until then everyone sees it on the public page, and you can take it back.
        {pendingOperators !== null && " It replaces the change that is scheduled now, and the delay starts again."}
      </p>
      <SendButton isLoading={isBusy} type="submit" variant="secondary">Schedule new operators</SendButton>
      <TransactionStatus className="empty:hidden" state={state} />
    </form>
  );
}
