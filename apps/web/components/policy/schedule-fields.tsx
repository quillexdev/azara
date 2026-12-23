"use client";

import { Field, Input, Select } from "@/components/ui/field.tsx";
import { amountText } from "@/lib/format.ts";
import { oftenText } from "@/lib/policy-form/describe.ts";
import { projectionOf, suggestPolicy } from "@/lib/policy-form/policy.ts";
import type { PolicyContext } from "@/lib/policy-form/policy.ts";
import type { PolicyFieldsProps } from "./recipients-fields.tsx";

type Props = PolicyFieldsProps & { context: PolicyContext };

export function PeriodField({ entries, onChange, problems, context }: Props) {
  const isTooBusy = (seconds: number) => entries.mode === "holders-twab" && projectionOf(context.check, seconds)?.fits === false;
  return (
    <Field error={problems.periodSeconds} help="When a period ends, what has come in is paid out as one epoch." label="Period">
      {(control) => (
        <Select
          {...control}
          onChange={(event) => { onChange({ periodSeconds: Number(event.target.value) }); }}
          value={entries.periodSeconds ?? suggestPolicy(entries, context).periodSeconds}
        >
          {context.config.periods.map((seconds) => (
            <option disabled={isTooBusy(seconds)} key={seconds} value={seconds}>
              {oftenText(seconds)}{isTooBusy(seconds) && ", too many transfers"}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

/** The smallest pool and the smallest payout. */
export function MinimumFields({ entries, onChange, problems, context }: Props) {
  const { symbol, decimals, maxPool } = context.asset;
  const suggested = suggestPolicy(entries, context);
  return (
    <>
      <Field
        error={problems.minPool}
        help={`If less has come in when a period ends, that period is added to the next one. Each epoch pays out at most ${amountText(maxPool, decimals).exact} ${symbol}. Anything above that rolls into the next one.`}
        label="Minimum pool"
      >
        {(control) => (
          <Input {...control} inputMode="decimal" onChange={(event) => { onChange({ minPool: event.target.value }); }} suffix={symbol} value={entries.minPool ?? suggested.minPool} />
        )}
      </Field>
      <Field
        error={problems.minAmount}
        help={`Whoever would get less gets nothing for that epoch. It isn't saved up for them, it stays in the pool. ${entries.mode === "holders-twab"
          ? "Without a minimum, anybody could send a few tokens to thousands of addresses, and the payouts of everybody else would have to wait."
          : "With 0, nobody is left out."}`}
        label="Minimum payout"
      >
        {(control) => (
          <Input {...control} inputMode="decimal" onChange={(event) => { onChange({ minAmount: event.target.value }); }} suffix={symbol} value={entries.minAmount ?? suggested.minAmount} />
        )}
      </Field>
    </>
  );
}
