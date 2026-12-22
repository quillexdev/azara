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
import { Button } from "@/components/ui/button.tsx";
import { focusFirstError } from "@/components/ui/field.tsx";
import { Spinner } from "@/components/ui/icons.tsx";
import { explainError, WALLET_TEXT, WalletError } from "@/lib/errors.ts";
import type { Explanation } from "@/lib/errors.ts";
import { dateText } from "@/lib/format.ts";
import { recipientsOf } from "@/lib/policy-form/policy.ts";
import type { PolicyContext, PolicyEntries } from "@/lib/policy-form/policy.ts";
import { publishPolicy } from "@/lib/policy-form/publish.ts";
import { useNow } from "@/lib/use-now.ts";
import { useTransaction } from "@/lib/use-transaction.ts";
import { loadCalls } from "./action.tsx";
import { readNewRules } from "./new-rules.ts";

type Props = {
  distributor: DistributorResponse;
  asset: ConfigResponse["assets"][number];
  config: ConfigResponse;
  /** What stands in the fields at first. */
  first: PolicyEntries;
  hasScheduled: boolean;
  onScheduled: () => void;
  onClose: () => void;
};

/** The same fields as in the wizard, and next to them what they would change. */
export function RulesForm({ distributor, asset, config, first, hasScheduled, onScheduled, onClose }: Props) {
  const { address, policy, recipients, roleDelay } = distributor;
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
  const { value, problems, isSame } = useMemo(() => readNewRules(entries, context, distributor), [entries, context, distributor]);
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
      if ((await send(schedulePolicy(address, hash), { done: "New rules scheduled" })) !== null) onScheduled();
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
        <div className="flex flex-wrap items-start gap-3">
          <SendButton disabledReason={isSame ? "These rules apply already." : null} isLoading={isPublishing || isBusy} type="submit">
            Schedule new rules
          </SendButton>
          <Button onClick={onClose} variant="quiet">Close</Button>
        </div>
        <p aria-live="polite" className="flex max-w-measure gap-2 empty:hidden">
          {isPublishing && (
            <>
              <Spinner className="mt-0.5" />
              Publishing the rules, so that anyone can check them. This can take up to 45 seconds.
            </>
          )}
        </p>
        <TransactionStatus className="empty:hidden" state={problem === null ? state : { step: "failed", hash: null, explanation: problem }} />
      </div>
    </form>
  );
}
