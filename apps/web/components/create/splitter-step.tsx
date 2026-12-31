"use client";

import type { Asset } from "@azara/protocol/api";
import { Field, Input, RadioGroup } from "@/components/ui/field.tsx";
import type { StepProps } from "./wizard.tsx";

/** For projects that owe their recipients a fixed part of everything they earn. */
export function SplitterStep({ entries, onChange, problems, asset }: StepProps & { asset: Asset }) {
  return (
    <>
      <RadioGroup
        choices={[
          { value: "no", label: "No", description: "You decide what you send to the distributor. All of it goes to the recipients." },
          {
            value: "yes", label: "Yes, share a fixed percentage",
            description: `You give out the splitter's address instead of the distributor's. It passes a fixed percentage of the ${asset.symbol} it receives on to the recipients. The rest stays in it for one beneficiary, until anyone sends it there.`,
          },
        ]}
        legend="Route revenue through a splitter?"
        name="splitter"
        onChange={(answer) => { onChange({ hasSplitter: answer === "yes" }); }}
        value={entries.hasSplitter ? "yes" : "no"}
      />
      {entries.hasSplitter && (
        <>
          <div className="grid items-start gap-x-8 gap-y-8 sm:grid-cols-[12rem_minmax(0,1fr)]">
            <Field error={problems.sharePercent} help="From 0.01 to 99.99." label="Share for recipients">
              {(control) => (
                <Input {...control} inputMode="decimal" onChange={(event) => { onChange({ sharePercent: event.target.value }); }} suffix="%" value={entries.sharePercent} />
              )}
            </Field>
            <Field error={problems.beneficiary} help="Everything that the recipients don't get belongs to this address." label="Beneficiary of the rest">
              {(control) => (
                <Input
                  {...control}
                  isMono
                  onChange={(event) => { onChange({ beneficiary: event.target.value }); }}
                  placeholder="0x"
                  spellCheck={false}
                  value={entries.beneficiary}
                />
              )}
            </Field>
          </div>
          <p className="max-w-measure border-l-2 border-warn pl-4">
            This percentage can never change. Only {asset.symbol} is shared. Other tokens belong to the beneficiary.
          </p>
        </>
      )}
    </>
  );
}
