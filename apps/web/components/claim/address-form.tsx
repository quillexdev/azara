"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { SyntheticEvent } from "react";
import type { Address } from "@azara/protocol";
import { Button } from "@/components/ui/button.tsx";
import { Field, focusFirstError, Input } from "@/components/ui/field.tsx";
import { readAddress } from "@/lib/address.ts";
import { claimPage, PAGES } from "@/lib/pages.ts";
import { openWalletDialog } from "@/lib/wallet.ts";

type Props = {
  asked: string | null;
  wallet: Address | null;
};

/** The address whose payouts are shown. It becomes part of the link, so that the page can be shared. */
export function AddressForm({ asked, wallet }: Props) {
  const router = useRouter();
  // What is typed counts until the page shows another address, for example after going back.
  const [typed, setTyped] = useState<{ text: string; asked: string | null; isChecked: boolean } | null>(null);
  const isTyping = typed !== null && typed.asked === asked;
  const text = isTyping ? typed.text : (asked ?? wallet ?? "");
  const reading = readAddress(text);
  const error = (isTyping ? typed.isChecked : asked !== null) ? reading.problem : null;

  const show = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setTyped({ text, asked, isChecked: true });
    if (reading.address !== null) router.push(claimPage(reading.address), { scroll: false });
    // The field is marked as wrong in the next render.
    else requestAnimationFrame(() => { focusFirstError(form); });
  };

  return (
    <form className="grid max-w-reading gap-4" noValidate onSubmit={show}>
      <Field error={error} label="Address">
        {(control) => (
          <Input
            {...control}
            isMono
            onChange={(event) => { setTyped({ text: event.target.value, asked, isChecked: false }); }}
            placeholder="0x"
            spellCheck={false}
            value={text}
          />
        )}
      </Field>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" variant="secondary">Show payouts</Button>
        {wallet === null ? (
          <Button onClick={openWalletDialog}>Connect wallet</Button>
        ) : (
          asked !== null && asked.toLowerCase() !== wallet && (
            <Button onClick={() => { router.push(PAGES.claim, { scroll: false }); }} variant="quiet">Show my payouts</Button>
          )
        )}
      </div>
    </form>
  );
}
