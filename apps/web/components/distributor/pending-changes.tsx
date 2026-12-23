import type { DistributorResponse } from "@azara/protocol/api";
import Link from "next/link";
import { Notice } from "@/components/domain/notice.tsx";
import { PolicyDiff } from "@/components/domain/policy-diff.tsx";
import { PolicySentence } from "@/components/domain/policy-sentence.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { DiffTable } from "@/components/ui/diff-table.tsx";
import { Disclosure } from "@/components/ui/disclosure.tsx";
import { Moment } from "@/components/ui/moment.tsx";
import { dateText } from "@/lib/format.ts";
import { to } from "@/lib/pages.ts";
import type { Served } from "./next-epoch.ts";

type Props = {
  distributor: DistributorResponse;
  served: Served;
  /** Which of the new operators are Azara's. Null when there are none, and when nobody knows. */
  servedLater: Served | null;
  /** When the first period that goes by the new rules began, or null. See rules.ts. */
  rulesSince: number | null;
  /** The time on the chain. A change that is due still waits for the next period, or for somebody to apply it. */
  now: number;
};

/** What the issuer has scheduled, and what it means for whoever waits for a payout. */
export function PendingChanges({ distributor, served, servedLater, rulesSince, now }: Props) {
  const { pendingOperators, pendingPolicy, pendingOwner } = distributor;
  return (
    <>
      {pendingOperators !== null && (
        <NewOperators change={pendingOperators} current={distributor.operators} now={now} served={served} servedLater={servedLater} />
      )}
      {pendingPolicy !== null && <NewRules change={pendingPolicy} distributor={distributor} now={now} since={rulesSince} />}
      {pendingOwner !== null && (
        <Notice title="Another address can become the issuer.">
          <p className="max-w-measure">
            The issuer has offered this distributor to the address below. As soon as that address accepts, it has all the
            rights of the issuer.
          </p>
          <AddressChip address={pendingOwner} label="Offered to" />
        </Notice>
      )}
    </>
  );
}

type OperatorsProps = {
  change: NonNullable<DistributorResponse["pendingOperators"]>;
  current: DistributorResponse["operators"];
} & Omit<Props, "distributor" | "rulesSince">;

function NewOperators({ change: { publisher, attester, effectiveAt }, current, served, servedLater, now }: OperatorsProps) {
  const isDue = now >= effectiveAt;
  const isAzaraIn = servedLater !== null && (servedLater.publisher || servedLater.attester);
  return (
    <Notice title={isDue ? "New operators can take effect now." : <>New operators take effect <When at={effectiveAt} /></>}>
      <p className="max-w-measure">
        After that, <AddressChip address={publisher} label="New publisher" /> and <AddressChip address={attester} label="New attester" /> decide
        future payouts.
      </p>
      <p className="max-w-measure">
        {isDue ? <>The delay ended on <Moment at={effectiveAt} />, so anyone can put</> : "Anyone can then put"} the change into effect with one
        transaction. Until somebody does, the old operators stay. {servedLater !== null && laterText(served, servedLater)}
      </p>
      <p className="max-w-measure">
        {!isAzaraIn && "An issuer that controls both new operators decides alone who gets the funds that no epoch has reserved yet. "}
        <Link className="text-link" href={to("/docs/roles-and-limits#new-operators")}>
          What new operators mean
        </Link>
      </p>
      <Disclosure summary="See what changes">
        <DiffTable
          caption="Operators now and after the change"
          rows={[
            { label: "Publisher", before: current.publisher, after: publisher },
            { label: "Attester", before: current.attester, after: attester },
          ].map(({ label, before, after }) => ({
            label,
            before: <AddressChip address={before} label={`${label} now`} />,
            after: <AddressChip address={after} label={`${label} after the change`} />,
            hasChanged: before !== after,
          }))}
        />
      </Disclosure>
    </Notice>
  );
}

/** What Azara does for the distributor from then on. */
function laterText(before: Served, { publisher, attester }: Served): string {
  if (publisher && attester) return "Azara runs both of the new ones.";
  if (publisher) return "After that Azara proposes the epochs, but somebody else confirms them.";
  if (attester) return "After that somebody else computes and proposes the epochs. Azara only confirms them.";
  return before.publisher || before.attester ? "Azara's services stop serving the distributor after that." : "Azara runs neither of the new ones.";
}

/** A date in two halves is hard to read. */
const When = ({ at }: { at: number }) => <span className="whitespace-nowrap">{dateText(at)}.</span>;

type RulesProps = {
  change: NonNullable<DistributorResponse["pendingPolicy"]>;
  distributor: DistributorResponse;
  since: number | null;
  now: number;
};

function NewRules({ change: { policy, recipients, policyHash, effectiveAt }, distributor, since, now }: RulesProps) {
  const { asset } = distributor;
  const before = distributor.policy === null ? null : { policy: distributor.policy, recipients: distributor.recipients };
  const [isDue, isDone] = [now >= effectiveAt, since !== null];
  const verb = isDone ? "took effect" : isDue ? "apply to the first period that starts after" : "take effect";
  return (
    <Notice title={<>New rules {verb} <When at={since ?? effectiveAt} /></>}>
      <p className="max-w-measure">
        {startText(isDue, isDone)}{" "}
        <Link className="text-link" href={to("/docs/roles-and-limits#new-rules")}>
          What new rules mean
        </Link>
      </p>
      {policy === null ? (
        <p className="max-w-measure">
          Nobody has published them yet. Only their hash is known: <span className="font-mono text-15 break-all">{policyHash}</span>
        </p>
      ) : (
        <Disclosure summary={isDone ? "See what has changed" : "See what changes"}>
          <div className="grid grid-cols-1 gap-8">
            {before !== null && <PolicyDiff after={{ policy, recipients }} asset={asset} before={before} isDone={isDone} />}
            {/* Once they count, the page shows them as its rules. */}
            {(!isDone || before === null) && (
              <div className="grid grid-cols-1 gap-3">
                <h3 className="text-17">The new rules</h3>
                <PolicySentence asset={asset} policy={policy} recipients={recipients} />
              </div>
            )}
          </div>
        </Disclosure>
      )}
    </Notice>
  );
}

/** When new rules begin to count, in the words of the guide. */
function startText(isDue: boolean, isDone: boolean): string {
  if (isDone) return "They count for the period that began then. Earlier epochs keep the old ones.";
  const start = isDue ? "They start right after an epoch that covers everything before them." : "They apply to the first period that starts after that.";
  return `${start} They never change an epoch that exists or a period that has already started.`;
}
