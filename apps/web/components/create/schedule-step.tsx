"use client";

import { MinimumFields, PeriodField } from "@/components/policy/schedule-fields.tsx";
import { Field, Input, Select } from "@/components/ui/field.tsx";
import { durationText } from "@/lib/format.ts";
import { firstEpochText, readSchedule, startLimits, suggestSchedule, unitsFor } from "@/lib/policy-form/create.ts";
import type { Duration } from "@/lib/policy-form/create.ts";
import type { PolicyContext, PolicyEntries } from "@/lib/policy-form/policy.ts";
import type { StepProps } from "./wizard.tsx";

type Props = StepProps & {
  /** All of them, also those that nobody has asked for yet. */
  openProblems: StepProps["problems"];
  context: PolicyContext & { now: number };
  onChangePolicy: (changes: Partial<PolicyEntries>) => void;
};

/** How often the pool is paid out, and how long everything takes. */
export function ScheduleStep({ entries, onChange, onChangePolicy, problems, openProblems, context }: Props) {
  const { config, now } = context;
  const { limits } = config;
  const { startAt, reviewPeriod, periodSeconds } = readSchedule(entries, context);
  const suggested = suggestSchedule(periodSeconds, config, now);
  const policyProps = { entries: entries.policy, onChange: onChangePolicy, problems, context };
  const isRefused = openProblems.start !== undefined || openProblems.review !== undefined;
  return (
    <>
      <p aria-live="polite" className="min-h-14 max-w-measure border-l-2 border-leaf pl-4 text-21">
        {isRefused || startAt === null || reviewPeriod === null
          ? "Enter a start and a review period to see when the first epoch closes."
          : firstEpochText({ startAt, periodSeconds, reviewPeriod }, now)}
      </p>
      <div className="grid items-start gap-x-8 gap-y-8 sm:grid-cols-2">
        <PeriodField {...policyProps} />
        <Field error={problems.start} help="The first period begins at this time, in UTC." label="Start">
          {(control) => (
            <Input
              {...control}
              {...startLimits(now, config)}
              onChange={(event) => { onChange({ start: event.target.value }); }}
              type="datetime-local"
              value={entries.start ?? suggested.start}
            />
          )}
        </Field>
        <MinimumFields {...policyProps} />
        <DurationField
          error={problems.review}
          help={`The issuer can stop an epoch during this time, before anybody can claim it. ${rangeText(limits.minReviewPeriod, limits.maxReviewPeriod)}`}
          label="Review period"
          onChange={(review) => { onChange({ review }); }}
          shortest={limits.minReviewPeriod}
          value={entries.review ?? suggested.review}
        />
        <DurationField
          error={problems.claim}
          help={`What nobody claims during this time returns to the distributor's next pool. ${rangeText(limits.minClaimWindow, limits.maxClaimWindow)}`}
          label="Claim window"
          onChange={(claim) => { onChange({ claim }); }}
          shortest={limits.minClaimWindow}
          value={entries.claim ?? suggested.claim}
        />
      </div>
      <p className="max-w-measure text-15 text-muted">
        The payout asset, the review period and the claim window can never change. The issuer can change the other rules, with a delay
        of {durationText(limits.roleDelay)}.
      </p>
    </>
  );
}

const rangeText = (shortest: number, longest: number) => `From ${durationText(shortest)} to ${durationText(longest)}.`;

type DurationProps = {
  label: string;
  help: string;
  error: string | undefined;
  value: Duration;
  onChange: (value: Duration) => void;
  shortest: number;
};

function DurationField({ label, help, error, value, onChange, shortest }: DurationProps) {
  return (
    <Field error={error} help={help} label={label}>
      {(control) => (
        <span className="grid grid-cols-2 gap-2">
          <Input {...control} inputMode="numeric" onChange={(event) => { onChange({ ...value, count: event.target.value }); }} value={value.count} />
          <Select aria-label={`${label}, unit`} onChange={(event) => { onChange({ ...value, unit: Number(event.target.value) }); }} value={value.unit}>
            {unitsFor(shortest).map(({ name, seconds }) => <option key={name} value={seconds}>{name}</option>)}
          </Select>
        </span>
      )}
    </Field>
  );
}
