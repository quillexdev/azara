"use client";

import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import type { Asset } from "@azara/protocol/api";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { SyntheticEvent } from "react";
import { SendButton } from "@/components/domain/send-button.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { Field, focusFirstError, Input } from "@/components/ui/field.tsx";
import { readAddress, readRecipient } from "@/lib/address.ts";
import { readPayment } from "@/lib/amount.ts";
import { PREFLIGHT_TEXT } from "@/lib/errors.ts";
import { amountText } from "@/lib/format.ts";
import { REVERT_TEXT } from "@/lib/revert-text.ts";
import { useTransaction } from "@/lib/use-transaction.ts";
import { loadCalls } from "./action.tsx";
import { Section } from "./section.tsx";

type Props = { address: Address; asset: Asset; owner: Address; onChanged: () => void };

/** For whatever somebody has sent here by mistake. The payout asset isn't part of that. */
export function TokensSection({ address, asset, owner, onChanged }: Props) {
  const { state, isBusy, send } = useTransaction();
  const [entries, setEntries] = useState<{ token: string; amount: string; to: string }>({ token: "", amount: "", to: owner });
  const [isChecked, setIsChecked] = useState(false);
  const change = (changes: Partial<typeof entries>) => { setEntries({ ...entries, ...changes }); setIsChecked(false); };

  const token = readForeignToken(entries.token, asset.address);
  const { data, error, refetch } = useQuery({
    queryKey: ["held", address, token.address],
    queryFn: async () => {
      const [{ publicClient }, { readForeign }] = await Promise.all([import("@/lib/chain.ts"), loadCalls()]);
      return token.address === null ? null : await readForeign(publicClient, address, token.address);
    },
    enabled: token.address !== null,
  });
  // Null says that there is no token at this address. Nobody knows yet while it is undefined.
  const isRefused = data === null;
  const held = data ?? null;
  const amount = readPayment(entries.amount, held?.decimals ?? 18);
  const to = readRecipient(entries.to);
  const isTooMuch = held !== null && amount.amount !== null && amount.amount > held.balance;
  const problems = {
    token: token.problem ?? (isRefused ? PREFLIGHT_TEXT.NOT_ERC20 : held === null ? "Wait until this token has been read." : null),
    amount: isTooMuch ? "The distributor holds less than that." : amount.problem,
    to: to.address === address ? "This is the distributor itself. Enter another address." : to.problem,
  };
  const shown = isChecked ? problems : { token: isRefused ? problems.token : null, amount: null, to: null };

  const giveBack = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setIsChecked(true);
    if (Object.values(problems).some((problem) => problem !== null) || token.address === null || amount.amount === null || to.address === null || held === null) {
      requestAnimationFrame(() => { focusFirstError(form); });
      return;
    }
    const { returnToken } = await loadCalls();
    const done = `Returned ${amountText(amount.amount, held.decimals).short} ${held.symbol}`;
    if ((await send(returnToken(address, token.address, to.address, amount.amount), { done })) === null) return;
    change({ amount: "" });
    void refetch();
    onChanged();
  };

  return (
    <Section title="Other tokens">
      <p className="max-w-measure wrap-anywhere">
        This distributor only pays out {asset.symbol}. If somebody has sent another token here, you can send it on. {REVERT_TEXT.CannotRescueAsset}
      </p>
      <form className="grid w-full max-w-reading grid-cols-1 gap-6" noValidate onSubmit={(event) => void giveBack(event)}>
        <Field
          error={shown.token}
          help={asset.address === ZERO_ADDRESS ? undefined : "For ETH, enter the zero address."}
          label="Token"
        >
          {(control) => (
            <Input
              {...control}
              isMono
              onChange={(event) => { change({ token: event.target.value }); }}
              placeholder="0x"
              readOnly={isBusy}
              spellCheck={false}
              value={entries.token}
            />
          )}
        </Field>
        {error !== null && <ErrorState onRetry={() => void refetch()} />}
        <Field
          error={shown.amount}
          help={held === null ? undefined : `The distributor holds ${amountText(held.balance, held.decimals).exact} ${held.symbol}.`}
          label="Amount"
        >
          {(control) => (
            <Input {...control} inputMode="decimal" onChange={(event) => { change({ amount: event.target.value }); }} readOnly={isBusy} value={entries.amount} />
          )}
        </Field>
        <Field error={shown.to} label="Send it to">
          {(control) => (
            <Input
              {...control}
              isMono
              onChange={(event) => { change({ to: event.target.value }); }}
              placeholder="0x"
              readOnly={isBusy}
              spellCheck={false}
              value={entries.to}
            />
          )}
        </Field>
        <SendButton isLoading={isBusy} state={state} type="submit" variant="secondary">Return other tokens</SendButton>
      </form>
    </Section>
  );
}

function readForeignToken(text: string, asset: Address) {
  const reading = readAddress(text);
  return reading.address === asset ? { address: null, problem: REVERT_TEXT.CannotRescueAsset } : reading;
}
