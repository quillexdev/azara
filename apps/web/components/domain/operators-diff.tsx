import type { Address } from "@azara/protocol";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { DiffTable } from "@/components/ui/diff-table.tsx";

type Operators = { publisher: Address; attester: Address };

/** Both addresses that decide about payouts, now and after they are replaced. */
export function OperatorsDiff({ before, after }: { before: Operators; after: Operators }) {
  return (
    <DiffTable
      caption="Operators now and after the change"
      itemLabel="Operator"
      rows={([["Publisher", "publisher"], ["Attester", "attester"]] as const).map(([label, role]) => ({
        label,
        before: <AddressChip address={before[role]} label={`${label} now`} />,
        after: <AddressChip address={after[role]} label={`${label} after the change`} />,
        hasChanged: before[role] !== after[role],
      }))}
    />
  );
}
