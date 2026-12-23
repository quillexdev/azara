"use client";

import { RadioGroup } from "@/components/ui/field.tsx";
import type { PolicyEntries, PolicyField, Problems } from "@/lib/policy-form/policy.ts";
import { HolderFields } from "./holder-fields.tsx";
import { ListFields } from "./list-fields.tsx";
import type { TokenCheck } from "./use-token-check.ts";

export type PolicyFieldsProps = {
  entries: PolicyEntries;
  onChange: (changes: Partial<PolicyEntries>) => void;
  /** What to show next to the fields. Empty while nobody has tried to go on. */
  problems: Problems<PolicyField>;
};

/** Who gets paid, and who doesn't. */
export function RecipientsFields({ entries, onChange, problems, tokenCheck }: PolicyFieldsProps & { tokenCheck: TokenCheck }) {
  return (
    <div className="grid grid-cols-1 gap-8">
      <RadioGroup
        choices={[
          { value: "holders-twab", label: "Token holders", description: "Everyone who holds a token, in proportion to their average balance over the period." },
          { value: "fixed-split", label: "Fixed list", description: "Addresses that you choose, each with a fixed share." },
        ]}
        error={problems.mode}
        legend="Who gets paid?"
        name="recipients"
        // The suggested minimum payout depends on the choice.
        onChange={(mode) => { onChange({ mode, minAmount: null }); }}
        value={entries.mode}
      />
      {entries.mode === "holders-twab" && <HolderFields entries={entries} onChange={onChange} problems={problems} tokenCheck={tokenCheck} />}
      {entries.mode === "fixed-split" && <ListFields entries={entries} onChange={onChange} problems={problems} />}
    </div>
  );
}
