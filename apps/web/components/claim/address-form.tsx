"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { SyntheticEvent } from "react";
import type { Address } from "@azara/protocol";
import { Button } from "@/components/ui/button.tsx";
import { Field, focusFirstError, Input } from "@/components/ui/field.tsx";
import { readAddress, withChecksum } from "@/lib/address.ts";
import { claimPage, PAGES } from "@/lib/pages.ts";
import { openWalletDialog } from "@/lib/wallet.ts";
import type { Asked } from "./claim-page.tsx";

type Props = {
  asked: Asked | null;
  wallet: Address | null;
};

/** The address whose payouts are shown. It becomes part of the link, so that the page can be shared. */
export function AddressForm({ asked, wallet }: Props) {
  const router = useRouter();
  /** The next page comes together with its payouts, and that can take a second. */
  const [isMoving, move] = useTransition();
  const [isReturning, goBack] = useTransition();
  const [typed, setTyped] = useState<string | null>(null);
  const [checked, setChecked] = useState<Asked | null>(null);
  const [shown, setShown] = useState(asked?.text);
  // What is typed counts until the page shows another address, for example after going back.
  if (shown !== asked?.text) {
    setShown(asked?.text);
    setTyped(null);
  }
  const known = asked === null ? wallet : asked.address;
  const text = typed ?? (known === null ? (asked?.text ?? "") : withChecksum(known));
  // A problem belongs to the text that has it, and not to what is typed after that.
  const error = [checked, asked].find((reading) => reading?.text === text)?.problem;

  const show = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const reading = readAddress(text);
    if (reading.address !== null) {
      move(() => { router.push(claimPage(reading.address), { scroll: false }); });
      return;
    }
    setChecked({ text, ...reading });
    requestAnimationFrame(() => { focusFirstError(form); });
  };

  return (
    <form className="grid max-w-reading gap-4" noValidate onSubmit={show}>
      <Field error={error} label="Address">
        {(control) => (
          <Input
            {...control}
            isMono
            onChange={(event) => { setTyped(event.target.value); }}
            placeholder="0x"
            spellCheck={false}
            value={text}
          />
        )}
      </Field>
      <div className="flex flex-wrap gap-3">
        <Button isLoading={isMoving} type="submit" variant="secondary">Show payouts</Button>
        {/* The payouts of an address in the link bring a button of their own, which claims them. */}
        {wallet === null && (asked === null || asked.address === null) && <Button onClick={openWalletDialog}>Connect wallet</Button>}
        {wallet !== null && asked !== null && asked.address !== wallet && (
          <Button isLoading={isReturning} onClick={() => { goBack(() => { router.push(PAGES.claim, { scroll: false }); }); }} variant="secondary">
            Show my payouts
          </Button>
        )}
      </div>
    </form>
  );
}
