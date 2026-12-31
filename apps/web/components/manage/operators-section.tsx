"use client";

import type { Address } from "@azara/protocol";
import { useState } from "react";
import type { ReactNode, SyntheticEvent } from "react";
import { laterText, runByAzara } from "@/components/distributor/next-epoch.ts";
import type { Served } from "@/components/distributor/next-epoch.ts";
import { TextWithAddresses } from "@/components/domain/addresses.tsx";
import { OperatorsDiff } from "@/components/domain/operators-diff.tsx";
import { SendButton } from "@/components/domain/send-button.tsx";
import { Disclosure } from "@/components/ui/disclosure.tsx";
import { Field, focusFirstError, Input } from "@/components/ui/field.tsx";
import { readRole, shortAddress } from "@/lib/address.ts";
import { dateText } from "@/lib/format.ts";
import { REVERT_TEXT } from "@/lib/revert-text.ts";
import { useNow } from "@/lib/use-now.ts";
import { useTransaction } from "@/lib/use-transaction.ts";
import { Action, loadCalls } from "./action.tsx";
import type { OnChain } from "./on-chain.ts";
import { Pending, Section } from "./section.tsx";

type Props = { address: Address; onChain: OnChain; roleDelay: number; onChanged: () => void };

/**
 * Few issuers ever need this, and it ends Azara's service, so the form is one tap away. It is the
 * other way round when Azara has replaced its operators: then nothing goes on without this change.
 */
export function OperatorsSection({ address, onChain, roleDelay, isRetired, onChanged }: Props & { isRetired: boolean }) {
  const isDue = useIsDue(onChain);
  const [scheduled, setScheduled] = useState(0);
  // After a change was scheduled, the form starts anew and is closed. The box above it says what is on its way.
  const onScheduled = () => { setScheduled(scheduled + 1); onChanged(); };
  const form = <OperatorsForm address={address} key={scheduled} onChain={onChain} onScheduled={onScheduled} roleDelay={roleDelay} />;
  return (
    <Section title={isRetired ? "Operators" : "Advanced"}>
      {isRetired && (
        <p className="max-w-measure">
          Azara has replaced its operators. This distributor still names an old one, so it gets no new epochs until new operators are in
          effect. Epochs that are already open aren&apos;t affected.
        </p>
      )}
      <ScheduledOperators onChain={onChain}>
        <div className="flex flex-wrap items-start gap-3 has-[p]:flex-col">
          {isDue && <ApplyOperators address={address} onChanged={onChanged} />}
          <Action onDone={onChanged} run={async (send) => send((await loadCalls()).cancelOperators(address), { done: "New operators taken back" })}>
            Take the new operators back
          </Action>
        </div>
      </ScheduledOperators>
      {isRetired && onChain.pendingOperators === null ? form : (
        // Its first line is as high as a button. This puts its words next to the title.
        <div className="-mt-2 w-full">
          <Disclosure key={scheduled} summary="Schedule new operators">{form}</Disclosure>
        </div>
      )}
    </Section>
  );
}

/** For everybody who isn't the issuer: once the delay is over, anyone can finish the change. */
export function DueOperators({ address, onChain, onChanged }: Pick<Props, "address" | "onChain" | "onChanged">) {
  const isDue = useIsDue(onChain);
  if (!isDue) return null;
  return (
    // The part above can end with a line of its own. Both lie on each other then.
    <div className="-mt-px">
      <Section title="New operators">
        <ScheduledOperators onChain={onChain}>
          <ApplyOperators address={address} onChanged={onChanged} />
        </ScheduledOperators>
      </Section>
    </div>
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

/** Shows nothing while no change is scheduled. */
function ScheduledOperators({ onChain, children }: { onChain: OnChain; children: ReactNode }) {
  const isDue = useIsDue(onChain);
  const { pendingOperators, azara: operators } = onChain;
  if (pendingOperators === null) return null;
  const { effectiveAt } = pendingOperators;
  const [served, servedLater] = [runByAzara(onChain, { operators }), runByAzara(pendingOperators, { operators })];
  return (
    <Pending>
      <h3 className="text-17">New operators are scheduled</h3>
      <p className="max-w-measure">
        {isDue ? `Since ${dateText(effectiveAt)}, anyone can` : `From ${dateText(effectiveAt)} on, anyone can`} put the change into effect with one
        transaction. Until somebody does, the old operators stay.
        {served !== null && servedLater !== null && ` ${laterText(served, servedLater)}`}
      </p>
      <OperatorsDiff after={pendingOperators} before={onChain} />
      {children}
    </Pending>
  );
}

const NOBODY = { publisher: "", attester: "" };

function OperatorsForm({ address, onChain, roleDelay, onScheduled }: Omit<Props, "onChanged"> & { onScheduled: () => void }) {
  const { publisher, attester, pendingOperators, azara } = onChain;
  const now = useNow();
  const { state, isBusy, send } = useTransaction();
  const served = runByAzara(onChain, { operators: azara });
  // Whoever has other operators finds Azara's own here, to come back to them.
  const start = azara === null || (served?.publisher && served.attester) ? NOBODY : azara;
  const [entries, setEntries] = useState(start);
  const [isChecked, setIsChecked] = useState(false);
  const change = (changes: Partial<typeof entries>) => { setEntries({ ...entries, ...changes }); setIsChecked(false); };

  const next = { publisher: readRole(entries.publisher), attester: readRole(entries.attester) };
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
    if ((await send(scheduleOperators(address, next.publisher.address, next.attester.address), { done: "New operators scheduled" })) !== null) onScheduled();
  };

  return (
    <form className="grid w-full max-w-reading grid-cols-1 gap-6" noValidate onSubmit={(event) => void schedule(event)}>
      {(["publisher", "attester"] as const).map((role) => (
        <Field error={isChecked ? problems[role] : null} help={<TextWithAddresses text={`Now ${shortAddress(onChain[role])}`} />} key={role} label={`New ${role}`}>
          {(control) => (
            <Input
              {...control}
              isMono
              onChange={(event) => { change({ [role]: event.target.value }); }}
              placeholder="0x"
              readOnly={isBusy}
              spellCheck={false}
              value={entries[role]}
            />
          )}
        </Field>
      ))}
      <p className="max-w-measure">
        {consequence(served, runByAzara({ publisher: next.publisher.address, attester: next.attester.address }, { operators: azara }))}
      </p>
      <p className="max-w-measure">
        {now !== null && `The change can take effect from ${dateText(now + roleDelay)} on. `}
        Until then everyone sees it on the public page, and you can take it back.
        {pendingOperators !== null && " It replaces the change that is scheduled now, and the delay starts again."}
      </p>
      <SendButton isLoading={isBusy} state={state} type="submit" variant="secondary">Schedule new operators</SendButton>
    </form>
  );
}

/** What the operators in the form mean for the payouts. An engine of Azara serves whoever names it, also next to a stranger's. */
function consequence(before: Served | null, after: Served | null): string {
  if (after?.publisher && after.attester) return "Azara runs both of these operators, so its engines serve this distributor after the change.";
  if (after?.publisher) {
    return "Azara only proposes the epochs after the change. You then have to run an attester with the software from the repository, or find somebody who does.";
  }
  if (after?.attester) {
    return "Azara only confirms the epochs after the change. You then have to run a publisher with the software from the repository, or find somebody who does.";
  }
  if (before !== null && !before.publisher && !before.attester) {
    return "Azara runs neither of these operators. You have to run the software from the repository, or find somebody who does.";
  }
  return "Azara's engines stop serving this distributor after the change. You then have to run the software from the repository, or find somebody who does. Epochs that are already open aren't affected.";
}
