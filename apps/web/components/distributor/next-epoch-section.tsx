import type { Policy } from "@azara/protocol";
import type { DistributorResponse, EpochsResponse } from "@azara/protocol/api";
import type { Route } from "next";
import type { ReactNode } from "react";
import { Amount } from "@/components/ui/amount.tsx";
import { Countdown } from "@/components/ui/countdown.tsx";
import { Link } from "@/components/ui/link.tsx";
import { Moment } from "@/components/ui/moment.tsx";
import { Progress } from "@/components/ui/progress.tsx";
import { StatusTag } from "@/components/ui/status-tag.tsx";
import { countOf } from "@/lib/format.ts";
import { HOLD_TEXT } from "@/lib/hold-text.ts";
import { epochPage, PAGES, to } from "@/lib/pages.ts";
import { nextPeriod, NOBODY_TO_PAY } from "./next-epoch.ts";
import type { NextPeriod, Served } from "./next-epoch.ts";

type Props = {
  distributor: DistributorResponse;
  /** The rules of the running period. See rules.ts. */
  policy: Policy | null;
  served: Served;
  /** The newest epoch there is. Null when there is none, or when nobody knows. */
  last: EpochsResponse["items"][number] | null;
  /** The time on the chain. */
  now: number;
};

/** When the next epoch comes, and what it would pay out. All of it is a forecast, and the words say so. */
export function NextEpochSection({ distributor, policy, served, last, now }: Props) {
  return (
    <section aria-labelledby="next" className="grid grid-cols-1 gap-x-12 gap-y-6 lg:grid-cols-[1fr_2fr]">
      <h2 className="text-28" id="next">
        Next epoch
      </h2>
      <div className="grid grid-cols-1 gap-6">
        {distributor.indexing !== null && <Indexing epochCount={distributor.epochCount} percent={distributor.indexing.percent} />}
        <Outlook distributor={distributor} last={last} now={now} policy={policy} served={served} />
      </div>
    </section>
  );
}

function Outlook({ distributor, policy, served, last, now }: Props) {
  const { hold, nextEpoch, maxPool, operators } = distributor;
  if (operators.retired) return <Text>There will be no next epoch until this distributor has new operators. Its funds stay where they are.</Text>;
  if (!served.publisher) return <Text>Only the publisher of this distributor knows when it will propose the next epoch.</Text>;
  if (maxPool === "0") return <Text>Azara proposes no epochs for assets that it hasn&apos;t checked.</Text>;
  if (hold !== null) return <Hold distributor={distributor} hold={hold} />;
  if (nextEpoch === null) return <Text>{HOLD_TEXT.POLICY_UNKNOWN}</Text>;
  const period = nextPeriod(nextEpoch, now);
  return (
    <>
      <Clock period={period} />
      <Pool distributor={distributor} next={nextEpoch} period={period} />
      {period.phase === "preparing" && <Preparing last={last} period={period} />}
      {period.periods > 1 && <SeveralPeriods count={period.periods} hasTransfers={policy?.mode === "holders-twab"} />}
    </>
  );
}

const Text = ({ children }: { children: ReactNode }) => <p className="max-w-measure">{children}</p>;

function TextLink({ href, children }: { href: Route; children: string }) {
  return (
    <Link className="text-link" href={href}>
      {children}
    </Link>
  );
}

// -------------------------------------------------- what holds it up

function Indexing({ percent, epochCount }: { percent: number; epochCount: number }) {
  return (
    <div className="grid max-w-measure grid-cols-1 gap-3">
      <p>
        Reading transfer history: {percent}%. The {epochCount === 0 ? "first" : "next"} epoch starts after this finishes.
      </p>
      <Progress label="Reading transfer history" part={percent / 100} />
    </div>
  );
}

type HoldProps = { distributor: DistributorResponse; hold: NonNullable<DistributorResponse["hold"]> };

function Hold({ distributor: { address }, hold: { code, periodStart, epochId } }: HoldProps) {
  return (
    <div className="grid grid-cols-1 gap-3">
      <p className="text-21">
        <StatusTag glyph="dashed" tone="warn">
          Epoch on hold
        </StatusTag>
      </p>
      <Text>{HOLD_TEXT[code]}</Text>
      <p className="max-w-measure text-muted">
        This is about the period that began on <Moment at={periodStart} />. The funds stay in the distributor in the meantime.
      </p>
      <p className="-my-2 flex flex-wrap gap-x-6 *:flex *:min-h-11 *:items-center">
        {epochId !== null && <TextLink href={epochPage(address, epochId)}>{`Epoch ${epochId}`}</TextLink>}
        <TextLink href={to("/docs/lifecycle-of-an-epoch#periods-on-hold")}>What helps now</TextLink>
      </p>
    </div>
  );
}

// ----------------------------------------------------- the usual case

function Clock({ period }: { period: NextPeriod }) {
  if (period.phase === "preparing") return <p className="text-28 font-bold sm:text-38">Being prepared</p>;
  const { phase, clock } = period;
  return (
    <div className="grid gap-1">
      <p className="text-15 text-muted">{phase === "ahead" ? "The first period starts in" : "This period ends in"}</p>
      <p className="min-h-[1.1em] text-28 font-bold sm:text-38">
        <Countdown doneText={phase === "ahead" ? "Started" : "Period over"} to={clock} />
      </p>
    </div>
  );
}

type PoolProps = {
  distributor: DistributorResponse;
  next: NonNullable<DistributorResponse["nextEpoch"]>;
  period: NextPeriod;
};

function Pool({ distributor: { asset, totals, maxPool }, next: { periodEnd, pool, minPool, belowMinimum, rolledOver }, period }: PoolProps) {
  if (belowMinimum) {
    return (
      <Text>
        The pool is below this distributor&apos;s minimum of <Amount asset={asset} value={minPool} />. It will roll into the next
        period.
      </Text>
    );
  }
  if (pool === "0") return <Text>No funds have arrived for it yet. A period without funds joins the next one.</Text>;
  const hadNobody = rolledOver === "NO_RECIPIENTS";
  if (hadNobody && period.phase === "rolling") return <Text>The last period ended on <Moment at={periodEnd} />. {NOBODY_TO_PAY}</Text>;
  return (
    <Text>
      {period.phase === "preparing" ? "It pays out about " : "If the period ended now, the epoch would pay out "}
      <Amount asset={asset} className="font-medium" value={pool} />
      {hadNobody && ", unless nobody would get a payout again"}.
      {BigInt(totals.available) > BigInt(maxPool) && " One epoch can't pay out more. The rest stays for the next one."}
    </Text>
  );
}

function Preparing({ last, period }: { last: Props["last"]; period: Extract<NextPeriod, { phase: "preparing" }> }) {
  const isWaiting = last !== null && (last.status === "proposed" || last.status === "review" || last.status === "stale");
  if (isWaiting) return <Text>A distributor prepares one epoch at a time, so epoch {last.id} has to open first.</Text>;
  return (
    <Text>
      The period ended on <Moment at={period.since} />.{" "}
      {period.isLate ? (
        <>
          This takes longer than usual. The <TextLink href={PAGES.status}>status page</TextLink> shows how Azara&apos;s services are doing.
        </>
      ) : (
        "Azara waits until its last block is safe before it proposes the epoch. This usually takes less than half an hour."
      )}
    </Text>
  );
}

/** Only transfers can make an epoch too large, and a fixed list has none. */
function SeveralPeriods({ count, hasTransfers }: { count: number; hasTransfers: boolean }) {
  return (
    <Text>
      The next epoch covers {countOf(count, "period")}.
      {hasTransfers && " If their transfers don't fit into one epoch, it covers as many of these periods as fit, and pays out their part of the funds. The next epochs cover the rest."}
    </Text>
  );
}
