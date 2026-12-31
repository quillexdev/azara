import type { Asset, EpochResponse, Recipients } from "@azara/protocol/api";
import type { ReactNode } from "react";
import { TextWithAddresses } from "@/components/domain/addresses.tsx";
import { PolicySentence } from "@/components/domain/policy-sentence.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { Disclosure } from "@/components/ui/disclosure.tsx";
import { HashChip } from "@/components/ui/hash-chip.tsx";
import { CheckIcon, CrossIcon } from "@/components/ui/icons.tsx";
import { Moment } from "@/components/ui/moment.tsx";
import { bytesText, countText } from "@/lib/format.ts";
import { unopenedText, verdictText } from "./timeline.ts";

type Props = {
  epoch: EpochResponse;
  /** Null for a fixed list, and when it isn't known. */
  token: Asset | null;
};

export function EpochDetails({ epoch, token }: Props) {
  const { root, dataHash, policyHash, policy, startBlock, endBlock, ledgerBytes, review, claimableAt, asset } = epoch;
  return (
    <section aria-labelledby="details" className="grid grid-cols-1 gap-6">
      <h2 className="text-28" id="details">
        Details
      </h2>
      <dl className="border-t border-line">
        <Row label="Root">
          <HashChip hash={root} label="Root" />
        </Row>
        <Row label="Ledger hash">
          <HashChip hash={dataHash} label="Ledger hash" />
          {ledgerBytes !== null && <Note>The ledger is {bytesText(ledgerBytes)}.</Note>}
        </Row>
        <Row label="Blocks">
          <Text>
            <span className="font-mono text-15">{countText(Number(startBlock))}</span> to{" "}
            <span className="font-mono text-15">{countText(Number(endBlock) - 1)}</span>
          </Text>
        </Row>
        <Row label="Rules">
          {policy !== null && (
            <Disclosure summary="Rules of this epoch">
              <PolicySentence asset={asset} policy={policy} recipients={recipientsOf(epoch, token)} />
            </Disclosure>
          )}
          <HashChip hash={policyHash} label="Policy hash" />
          {policy === null && <Note>Nobody has published the rules behind this hash.</Note>}
        </Row>
        {unopenedText(epoch.status) !== "Never opened" && (
          <Row label="Dust">
            <Text>
              <Dust epoch={epoch} />
            </Text>
          </Row>
        )}
        {(review !== null || claimableAt !== null) && (
          <Row label="Checks">
            <Checks epoch={epoch} />
          </Row>
        )}
      </dl>
    </section>
  );
}

/** Azara only knows what its own attester has compared. */
function Checks({ epoch: { status, review, engines } }: { epoch: EpochResponse }) {
  if (review === null) return <Text>The attester has confirmed this epoch. Azara has no record of what it checked.</Text>;
  return (
    <>
      <Text>{verdictText(status, review.verdict)}</Text>
      <Note>
        Checked on <Moment at={review.checkedAt} />. {languagesText(engines)}
      </Note>
      <Disclosure summary="What the attester checked">
        <ul className="grid grid-cols-1 gap-2">
          {review.checks.map(({ id, passed, detail }) => (
            <li className="flex max-w-measure gap-2 text-15 wrap-anywhere" key={id}>
              {passed ? <CheckIcon className="mt-0.5 size-4 text-leaf" /> : <CrossIcon className="mt-0.5 size-4 text-danger" />}
              <span>
                <span className="sr-only">{passed ? "Passed: " : "Failed: "}</span>
                <TextWithAddresses text={detail} />
              </span>
            </li>
          ))}
        </ul>
      </Disclosure>
    </>
  );
}

/** Nobody knows what a publisher of somebody else runs. */
function languagesText({ publisher, attester }: EpochResponse["engines"]): string {
  if (publisher === null) return attester === null ? "" : `The attester's engine is written in ${attester}.`;
  return `The publisher's engine is written in ${publisher}${attester === null ? "" : `, the attester's in ${attester}`}.`;
}

/** Whose rules these are can only be said in full while the token is still the one of the distributor. */
function recipientsOf({ policy, recipients }: EpochResponse, token: Asset | null): Recipients {
  if (policy?.mode === "fixed-split") return { kind: "fixed", count: recipients };
  return token === null ? { kind: "unknown" } : { kind: "holders", token };
}

function Dust({ epoch: { dust, asset, policy } }: { epoch: EpochResponse }) {
  if (dust === "0") return "Nothing is left over.";
  // Without published rules nobody can tell whether small payouts were left out as well.
  const from = policy === null || policy.minAmount === "0" ? "left over from rounding" : "left over from rounding and from payouts below the minimum";
  return (
    <>
      <Amount asset={asset} value={dust} /> {from} stays in the distributor.
    </>
  );
}

/** On the line of its label, like the buttons in the other rows. */
const Text = ({ children }: { children: ReactNode }) => <p className="max-w-measure sm:pt-2">{children}</p>;
const Note = ({ children }: { children: ReactNode }) => <p className="max-w-measure text-15 text-muted">{children}</p>;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-x-6 border-b border-line py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
      <dt className="text-muted sm:flex sm:h-11 sm:items-center">{label}</dt>
      <dd className="grid min-w-0 grid-cols-1 content-start wrap-anywhere sm:min-h-11">{children}</dd>
    </div>
  );
}
