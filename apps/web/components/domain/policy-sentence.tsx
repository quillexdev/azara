import type { Policy } from "@azara/protocol";
import type { Asset, Recipients } from "@azara/protocol/api";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { CodeBlock } from "@/components/ui/code-block.tsx";
import { Disclosure } from "@/components/ui/disclosure.tsx";
import { HOLD_TEXT } from "@/lib/hold-text.ts";
import { policySentences } from "./policy-text.ts";

type Props = {
  /** Null while nobody has published the rules behind the hash on chain. */
  policy: Policy | null;
  recipients: Recipients;
  /** The payout asset. */
  asset: Asset;
};

/** The rules of a distributor as sentences, with the exact rules one tap away. */
export function PolicySentence({ policy, recipients, asset }: Props) {
  if (policy === null) return <p className="max-w-measure">{HOLD_TEXT.POLICY_UNKNOWN}</p>;
  const hasExcluded = policy.mode === "holders-twab" && policy.exclude.length > 0;
  // A number stays on the line of what it counts.
  const text = policySentences(policy, recipients, asset).join(" ").replace(/(\d) /g, "$1\u00a0");
  return (
    <div className="grid grid-cols-1 gap-2">
      <p className="max-w-measure text-21 wrap-anywhere">{text}</p>
      {hasExcluded && (
        <Disclosure summary="Show excluded addresses">
          <ul className="grid grid-cols-1 gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
            {policy.exclude.map((address) => (
              <li key={address}>
                <AddressChip address={address} label="Excluded address" />
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
      <Disclosure summary="View raw policy">
        <CodeBlock code={JSON.stringify(policy, null, 2)} label="Policy" />
      </Disclosure>
    </div>
  );
}
