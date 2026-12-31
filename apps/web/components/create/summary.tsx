import { TextWithAddresses } from "@/components/domain/addresses.tsx";
import type { Fact } from "@/lib/policy-form/describe.ts";

/** What has been chosen so far. It stands beside every step, or below it in a narrow window. */
export function Summary({ facts }: { facts: readonly Fact[] }) {
  return (
    <div className="grid gap-4">
      <h2 className="text-17">Summary</h2>
      <dl className="grid gap-3 text-15">
        {facts.map(({ label, text }) => (
          <div key={label}>
            <dt className="text-muted">{label}</dt>
            <dd className="wrap-anywhere"><TextWithAddresses text={text} /></dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
