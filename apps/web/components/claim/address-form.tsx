"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { SyntheticEvent } from "react";
import { flushSync } from "react-dom";
import type { Address } from "@azara/protocol";
import { Button } from "@/components/ui/button.tsx";
import { Field, focusFirstError, Input } from "@/components/ui/field.tsx";
import { readTyped } from "@/lib/claims/typed.ts";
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
  const [isReading, setIsReading] = useState(false);
  /** The next page comes together with its payouts, and that can take a second. */
  const [isMoving, move] = useTransition();
  const [typed, setTyped] = useState<string | null>(null);
  const [checked, setChecked] = useState<Asked | null>(null);
  const [shown, setShown] = useState(asked?.text);
  // What is typed counts until the page shows another address, for example after going back.
  if (shown !== asked?.text) {
    setShown(asked?.text);
    setTyped(null);
  }
  const text = typed ?? asked?.text ?? wallet ?? "";
  // A problem belongs to the text that has it, and not to what is typed after that.
  const error = [checked, asked].find((reading) => reading?.text === text)?.problem;

  const show = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setIsReading(true);
    const reading = await readTyped("readAddress", text);
    setIsReading(false);
    if (reading.address !== null) {
      move(() => { router.push(claimPage(reading.address), { scroll: false }); });
      return;
    }
    // After waiting, React may render later than the next frame, and only a field that is marked as wrong gets the focus.
    flushSync(() => { setChecked({ text, ...reading }); });
    focusFirstError(form);
  };

  return (
    <form className="grid max-w-reading gap-4" noValidate onSubmit={(event) => void show(event)}>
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
        <Button isLoading={isReading || isMoving} type="submit" variant="secondary">Show payouts</Button>
        {/* The payouts of an address in the link bring a button of their own, which claims them. */}
        {wallet === null && (asked === null || asked.address === null) && <Button onClick={openWalletDialog}>Connect wallet</Button>}
        {wallet !== null && asked !== null && asked.address !== wallet && (
          <Button onClick={() => { router.push(PAGES.claim, { scroll: false }); }} variant="secondary">Show my payouts</Button>
        )}
      </div>
    </form>
  );
}
