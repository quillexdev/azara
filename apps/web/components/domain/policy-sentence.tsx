import type { FixedPolicy, Policy } from "@azara/protocol";
import type { Asset, Recipients } from "@azara/protocol/api";
import { memo } from "react";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { CodeBlock } from "@/components/ui/code-block.tsx";
import { Disclosure } from "@/components/ui/disclosure.tsx";
import { withChecksum } from "@/lib/address.ts";
import { cx } from "@/lib/classes.ts";
import { HOLD_TEXT } from "@/lib/hold-text.ts";
import { partsOf, policySentences } from "./policy-text.ts";

type Props = {
  /** Null while nobody has published the rules behind the hash on chain. */
  policy: Policy | null;
  recipients: Recipients;
  /** The payout asset. */
  asset: Asset;
  /** Shows every digit of whoever gets paid, and a short list without a tap, right before money depends on it. */
  isFull?: boolean;
};

const LIST = "grid grid-cols-1 gap-x-6 sm:grid-cols-2 lg:grid-cols-3";
/** Everybody on a list of this length can be read at one glance. A list can have 500, and buttons for each would make the page slow. */
const SHORT = 10;

/**
 * The rules of a distributor as sentences, with who gets paid by them. Anybody can call a token
 * like another one, so its address stands there as well. The exact rules are one tap away.
 */
export function PolicySentence({ policy, recipients, asset, isFull = false }: Props) {
  if (policy === null) return <p className="max-w-measure">{HOLD_TEXT.POLICY_UNKNOWN}</p>;
  // A number stays on the line of what it counts.
  const text = policySentences(policy, recipients, asset).join(" ").replace(/(\d) /g, "$1\u00a0");
  return (
    <div className="grid grid-cols-1 gap-2">
      <p className="max-w-measure text-21 wrap-anywhere">{text}</p>
      {policy.mode === "holders-twab" ? (
        <>
          <p className="flex flex-wrap items-center gap-x-3">
            <span className="text-15 text-muted">Token</span>
            <AddressChip address={policy.token} isFull={isFull} label="Token" />
          </p>
          {policy.exclude.length > 0 && (
            <Disclosure summary="Show excluded addresses">
              <ul className={LIST}>
                {policy.exclude.map((address) => (
                  <li key={address}>
                    <AddressChip address={address} label="Excluded address" />
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
        </>
      ) : (
        <FixedList isFull={isFull} policy={policy} />
      )}
      <Disclosure summary="View raw policy">
        <CodeBlock code={JSON.stringify(policy, null, 2)} label="Policy" />
      </Disclosure>
    </div>
  );
}

/** The last step of the wizard renders again with every key, and a list of 500 is too long for that. */
const FixedList = memo(function FixedList({ policy, isFull }: { policy: FixedPolicy; isFull: boolean }) {
  const parts = partsOf(policy);
  const isShort = parts.length <= SHORT;
  const list = (
    <ul className={isShort && !isFull ? LIST : cx("grid grid-cols-1 gap-y-3", isShort && "sm:gap-y-0")}>
      {parts.map(({ account, part }) => (
        <li className="flex items-center gap-x-3 text-15" key={account}>
          {isShort ? (
            <AddressChip address={account} isFull={isFull} label="Recipient" />
          ) : (
            // Every digit as text, so that the search of the browser finds it.
            <span className="font-mono break-all">{withChecksum(account)}</span>
          )}
          <span className="min-w-14 shrink-0 text-right whitespace-nowrap">{part}</span>
        </li>
      ))}
    </ul>
  );
  return isShort && isFull ? list : <Disclosure summary="Show recipients">{list}</Disclosure>;
});
