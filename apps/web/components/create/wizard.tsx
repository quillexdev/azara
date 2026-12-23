"use client";

import type { ConfigResponse } from "@azara/protocol/api";
import { useMemo, useState } from "react";
import type { SyntheticEvent } from "react";
import { RecipientsFields } from "@/components/policy/recipients-fields.tsx";
import { useTokenCheck } from "@/components/policy/use-token-check.ts";
import { Button } from "@/components/ui/button.tsx";
import { focusFirstError } from "@/components/ui/field.tsx";
import { StepWizard } from "@/components/ui/step-wizard.tsx";
import { readCreation, STEPS } from "@/lib/policy-form/create.ts";
import type { CreateContext, CreateEntries, CreateField } from "@/lib/policy-form/create.ts";
import { describeEntries } from "@/lib/policy-form/describe.ts";
import { changeDraft, useDraft } from "@/lib/policy-form/draft.ts";
import type { PolicyEntries, Problems } from "@/lib/policy-form/policy.ts";
import { useNow } from "@/lib/use-now.ts";
import { useWallet } from "@/lib/wallet.ts";
import { AssetStep } from "./asset-step.tsx";
import { ReviewStep } from "./review-step.tsx";
import { ScheduleStep } from "./schedule-step.tsx";
import { SplitterStep } from "./splitter-step.tsx";
import { Summary } from "./summary.tsx";
import { useCreation } from "./use-creation.ts";

const LAST = STEPS.length - 1;
const MINUTE = 60;

export type StepProps = {
  entries: CreateEntries;
  onChange: (changes: Partial<CreateEntries>) => void;
  /** What to show next to the fields. Empty while nobody has tried to go on. */
  problems: Problems<CreateField>;
};

/** Leads from the asset to the contract. Everything that is typed survives a reload of the page. */
export function Wizard({ config, at }: { config: ConfigResponse; at: number }) {
  const { step, entries } = useDraft();
  const { address: wallet } = useWallet();
  const tokenCheck = useTokenCheck(entries.policy.mode === "holders-twab" ? entries.policy.token : "");
  const creation = useCreation();
  /** The step that somebody has tried to leave although something in it was wrong. */
  const [checkedStep, setCheckedStep] = useState<number | null>(null);

  // A list can have 500 lines, and the clock ticks every second.
  const now = Math.floor((useNow() ?? at) / MINUTE) * MINUTE;
  const { check } = tokenCheck;
  const context: CreateContext = useMemo(() => ({ config, check, now, wallet }), [config, check, now, wallet]);
  const { value, problems } = useMemo(() => readCreation(entries, context), [entries, context]);
  const facts = useMemo(() => describeEntries(entries, context), [entries, context]);
  const asset = config.assets.find(({ address }) => address === entries.asset);
  // Every other step counts in the asset. Azara may have stopped offering the one of an old draft.
  const current = asset === undefined ? 0 : step;

  const goTo = (next: number) => { changeDraft((draft) => ({ ...draft, step: next })); };
  const change = (changes: Partial<CreateEntries>) => {
    // With the step that is on the page, or a new asset for an old draft would lead away from it.
    changeDraft((draft) => ({ ...draft, step: current, entries: { ...draft.entries, ...changes } }));
  };
  const changePolicy = (changes: Partial<PolicyEntries>) => {
    changeDraft((draft) => ({ ...draft, entries: { ...draft.entries, policy: { ...draft.entries.policy, ...changes } } }));
  };

  const goOn = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    // On the last step everything counts. An entry can become wrong on its own, a start in the past for example.
    const steps = STEPS.slice(current === LAST ? 0 : current, current + 1);
    const wrong = steps.findIndex(({ fields }) => fields.some((field) => problems[field] !== undefined));
    if (wrong === -1) {
      setCheckedStep(null);
      if (current < LAST) goTo(current + 1);
      else if (value !== null) void creation.create(value);
      return;
    }
    const wrongStep = current === LAST ? wrong : current;
    setCheckedStep(wrongStep);
    goTo(wrongStep);
    // The fields are marked as wrong in the next render.
    requestAnimationFrame(() => { focusFirstError(form); });
  };

  const props: StepProps = { entries, onChange: change, problems: checkedStep === current ? problems : {} };
  return (
    <StepWizard
      current={current}
      onGoTo={goTo}
      steps={STEPS.map(({ name }) => name)}
      summary={<Summary facts={facts.filter((fact) => fact.step <= current)} />}
    >
      <form className="grid grid-cols-1 gap-8" noValidate onSubmit={goOn}>
        {current === 0 && <AssetStep {...props} assets={config.assets} />}
        {current === 1 && <RecipientsFields entries={entries.policy} onChange={changePolicy} problems={props.problems} tokenCheck={tokenCheck} />}
        {asset !== undefined && (
          <>
            {current === 2 && (
              <ScheduleStep {...props} context={{ config, asset, check, now }} onChangePolicy={changePolicy} openProblems={problems} />
            )}
            {current === 3 && <SplitterStep {...props} asset={asset} />}
            {current === LAST && (
              <ReviewStep {...props} asset={asset} context={context} creation={creation} facts={facts} onGoTo={goTo} openProblems={problems} />
            )}
          </>
        )}
        {current < LAST && (
          <div className="flex flex-wrap items-start gap-3">
            <Button type="submit">Continue</Button>
            {current > 0 && <Button onClick={() => { goTo(current - 1); }} variant="quiet">Back</Button>}
          </div>
        )}
      </form>
    </StepWizard>
  );
}
