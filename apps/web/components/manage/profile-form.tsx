"use client";

import type { DistributorResponse } from "@azara/protocol/api";
import { useState } from "react";
import type { SyntheticEvent } from "react";
import { SendButton } from "@/components/domain/send-button.tsx";
import { TransactionStatus } from "@/components/domain/transaction-status.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Field, focusFirstError, Input, Textarea } from "@/components/ui/field.tsx";
import { api } from "@/lib/api.ts";
import { countText } from "@/lib/format.ts";
import { LONGEST, newDeadline, profileMessage, readProfile } from "./signed.ts";
import type { Profile } from "./signed.ts";
import { useSigned } from "./use-signed.ts";

type Props = {
  distributor: Pick<DistributorResponse, "address" | "profile" | "profileNonce">;
  /** Reads the distributor again. Also after a failure, because the nonce may be used. */
  onSettled: () => void;
  /** Where the form can be put away again. */
  onClose?: () => void;
};

/** The name and the texts of a distributor. Only its owner can sign them, and they cost no gas. */
export function ProfileForm({ distributor: { address, profile, profileNonce }, onSettled, onClose }: Props) {
  const { state, isBusy, sign } = useSigned();
  const [typed, setTyped] = useState<Profile | null>(null);
  const [isChecked, setIsChecked] = useState(false);
  const entries = typed ?? { name: profile?.name ?? "", description: profile?.description ?? "", website: profile?.website ?? "" };
  const { value, problems } = readProfile(entries);
  const shown = isChecked ? problems : {};
  const change = (changes: Partial<Profile>) => { setTyped({ ...entries, ...changes }); };

  const save = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setIsChecked(true);
    if (Object.keys(problems).length > 0) {
      requestAnimationFrame(() => { focusFirstError(form); });
      return;
    }
    const deadline = newDeadline();
    await sign(
      profileMessage(address, value, profileNonce, deadline),
      (signature) => api.saveProfile(address, { ...value, nonce: profileNonce, deadline, signature }),
      "Profile saved",
    );
    onSettled();
  };

  return (
    <form className="grid w-full max-w-reading grid-cols-1 gap-6" noValidate onSubmit={(event) => void save(event)}>
      <Field error={shown.name} help="Everyone sees it, with a note that the issuer has set it." label="Name">
        {(control) => <Input {...control} onChange={(event) => { change({ name: event.target.value }); }} readOnly={isBusy} value={entries.name} />}
      </Field>
      <Field
        error={shown.description}
        help={`Optional. ${countText(value.description.length)} of ${countText(LONGEST.description)} characters.`}
        label="Description"
      >
        {(control) => (
          <Textarea {...control} onChange={(event) => { change({ description: event.target.value }); }} readOnly={isBusy} rows={3} value={entries.description} />
        )}
      </Field>
      <Field error={shown.website} help="Optional." label="Website">
        {(control) => (
          <Input
            {...control}
            inputMode="url"
            onChange={(event) => { change({ website: event.target.value }); }}
            placeholder="https://"
            readOnly={isBusy}
            spellCheck={false}
            value={entries.website}
          />
        )}
      </Field>
      <div className="grid justify-items-start gap-3">
        <div className="flex flex-wrap items-start gap-3 has-[p]:flex-col">
          <SendButton isLoading={isBusy} type="submit">Save profile</SendButton>
          {onClose !== undefined && <Button onClick={onClose} variant="quiet">Close</Button>}
        </div>
        <p className="text-15 text-muted">Your wallet asks for a signature. That costs no gas.</p>
        <TransactionStatus state={state} />
      </div>
    </form>
  );
}
