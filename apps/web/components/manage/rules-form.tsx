"use client";

import type { ConfigResponse, DistributorResponse } from "@azara/protocol/api";
import { useMemo, useRef, useState } from "react";
import type { SyntheticEvent } from "react";
import { PolicyDiff } from "@/components/domain/policy-diff.tsx";
import { SendButton } from "@/components/domain/send-button.tsx";
import { TransactionStatus } from "@/components/domain/transaction-status.tsx";
import { RecipientsFields } from "@/components/policy/recipients-fields.tsx";
import { MinimumFields, PeriodField } from "@/components/policy/schedule-fields.tsx";
import { useTokenCheck } from "@/components/policy/use-token-check.ts";
import { ButtonRow } from "@/components/ui/button-row.tsx";
import { Button } from "@/components/ui/button.tsx";
import { focusFirstError } from "@/components/ui/field.tsx";
import { Spinner } from "@/components/ui/icons.tsx";
import { explainError, WALLET_TEXT, WalletError } from "@/lib/errors.ts";
import type { Explanation } from "@/lib/errors.ts";
import { amountText, dateText } from "@/lib/format.ts";
import { recipientsOf } from "@/lib/policy-form/policy.ts";
import type { PolicyContext, PolicyEntries } from "@/lib/policy-form/policy.ts";
import { publishPolicy } from "@/lib/policy-form/publish.ts";
import { useNow } from "@/lib/use-now.ts";
import { useTransaction } from "@/lib/use-transaction.ts";
import { loadCalls } from "./action.tsx";
import { readNewRules, RULES_REVERTS } from "./new-rules.ts";

export type Rules = Pick<DistributorResponse, "policyHash" | "policy" | "recipients">;

type Props = {
  distributor: DistributorResponse;
  /** The ones that count now, also when the contract hasn't written them down yet. */
  rules: Rules;
  asset: ConfigResponse["assets"][number];
  config: ConfigResponse;
  /** What stands in the fields at first. */
  first: PolicyEntries;
  /** Why the contract doesn't accept other rules right now, or null. */
  blocked: string | null;
  /** Other rules are waiting that don't count yet. */
  hasScheduled: boolean;
  onScheduled: () => void;
  onClose: () => void;
};

/** The same fields as in the wizard, and next to them what they would change. */
export function RulesForm({ distributor, rules, asset, config, first, blocked, hasScheduled, onScheduled, onClose }: Props) {
  const { address, reviewPeriod, roleDelay } = distributor;
  const { policyHash, policy, recipients } = rules;
  const now = useNow();
  const [entries, setEntries] = useState(first);
  /** The same entries, for the code that goes on after the upload. */
  const latest = useRef(first);
  const [isChecked, setIsChecked] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [problem, setProblem] = useState<Explanation | null>(null);
  const { state, isBusy, send, reset } = useTransaction();
  const tokenCheck = useTokenCheck(entries.mode === "holders-twab" ? entries.token : "");

  const { check } = tokenCheck;
  const context: PolicyContext = useMemo(() => ({ config, asset, check }), [config, asset, check]);
  const { value, problems, isSame } = useMemo(
    () => readNewRules(entries, context, { policyHash, reviewPeriod }),
    [entries, context, policyHash, reviewPeriod],
  );
  const change = (changes: Partial<PolicyEntries>) => {
    latest.current = { ...latest.current, ...changes };
    setEntries(latest.current);
  };
  const fields = { entries, problems: isChecked ? problems : {}, onChange: change };

  const schedule = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setIsChecked(true);
    if (value === null) {
      requestAnimationFrame(() => { focusFirstError(form); });
      return;
    }
    if (isPublishing || isBusy) return;
    setProblem(null);
    reset();
    setIsPublishing(true);
    try {
      const hash = await publishPolicy(value);
      // The wallet may only be asked for what the page still shows by then.
      if (latest.current !== entries) throw new WalletError({ text: WALLET_TEXT.changedMeanwhile });
      const { schedulePolicy } = await loadCalls();
      setIsPublishing(false);
      if ((await send(schedulePolicy(address, hash), { done: "New rules scheduled", texts: RULES_REVERTS })) !== null) onScheduled();
    } catch (error) {
      setIsPublishing(false);
      setProblem(explainError(error));
    }
  };

  return (
    <form className="grid w-full grid-cols-1 gap-8 border-t border-line pt-6" noValidate onSubmit={(event) => void schedule(event)}>
      <h3 className="text-21">New rules</h3>
      <RecipientsFields {...fields} tokenCheck={tokenCheck} />
      <div className="grid items-start gap-x-8 gap-y-8 sm:grid-cols-2">
        <PeriodField {...fields} context={context} />
        <MinimumFields {...fields} context={context} />
      </div>
      {value !== null && policy !== null && !isSame && (
        <PolicyDiff after={{ policy: value, recipients: recipientsOf(value, check) }} asset={asset} before={{ policy, recipients }} />
      )}
      <div className="grid justify-items-start gap-4">
        <p className="max-w-measure">
          {now !== null && `Takes effect for the first period that starts after ${dateText(now + roleDelay)}. `}
          Until then everyone sees the change on the public page, and you can take it back.
          {hasScheduled && " It replaces the rules that are scheduled now, and the delay starts again."}
        </p>
        <p className="max-w-measure">
          New rules start right after an epoch that covers everything before them. That epoch doesn&apos;t wait for the old minimum pool, but there
          has to be something to pay out. Funds that arrive before it are still shared by the old rules, even after this date. That epoch pays out
          at most {amountText(asset.maxPool, asset.decimals).exact} {asset.symbol}, and the new rules share everything above that. If nothing has
          been paid out for a while, send a small amount first, and the rest once its epoch is open.
        </p>
        <ButtonRow>
          <SendButton disabledReason={blocked ?? (isSame ? "These rules apply already." : null)} isLoading={isPublishing || isBusy} type="submit">
            Schedule new rules
          </SendButton>
          <Button onClick={onClose} variant="quiet">Close</Button>
        </ButtonRow>
        <p aria-live="polite" className="flex max-w-measure gap-2 empty:absolute">
          {isPublishing && (
            <>
              <Spinner className="mt-0.5" />
              Publishing the rules, so that anyone can check them. This can take up to 45 seconds.
            </>
          )}
        </p>
        <TransactionStatus state={problem === null ? state : { step: "failed", hash: null, explanation: problem }} />
      </div>
    </form>
  );
}
