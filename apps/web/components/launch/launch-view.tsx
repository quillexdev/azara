"use client";

import type { LaunchResponse, LaunchStep } from "@azara/protocol/api";
import type { First } from "@/components/status/first-answer.ts";
import { Freshness, Headline, SILENT } from "@/components/status/headline.tsx";
import type { Look } from "@/components/status/headline.tsx";
import { Report, Section } from "@/components/status/report.tsx";
import { useLive } from "@/components/status/use-live.ts";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { AlertIcon } from "@/components/ui/icons.tsx";
import { SkeletonLines } from "@/components/ui/skeleton.tsx";
import { api } from "@/lib/api.ts";
import { ApiError, explainError } from "@/lib/errors.ts";
import { dateText } from "@/lib/format.ts";
import { FundingAddress } from "./funding.tsx";
import { LinkedText } from "./linked-text.tsx";
import type { Networks } from "./networks.ts";
import { nextStepOf } from "./next-step.ts";
import type { NextStep } from "./next-step.ts";
import { Checks, Steps } from "./steps.tsx";

type Props = { first: First<LaunchResponse>; networks: Networks };

const NOT_STARTED: Look = { text: "The launch hasn't started yet.", tone: "neutral", glyph: "dashed" };

/** What happens next on the way to mainnet, for the owner. Nothing here changes anything. */
export function LaunchView({ first, networks }: Props) {
  const { data: launch, contact, answeredAt, error, retry } = useLive("launch", (signal) => api.launch({ signal }), first);
  const freshness = <Freshness answeredAt={answeredAt} contact={contact} />;
  if (launch === undefined) {
    // `ops` begins soon after its first start, and the API says so until then.
    const hasNotStarted = error instanceof ApiError && error.code === "UPSTREAM_UNAVAILABLE";
    const isLoading = contact !== "none";
    return (
      <Report>
        <Headline look={isLoading ? null : hasNotStarted ? NOT_STARTED : SILENT} title="Launch">
          {hasNotStarted && <p className="max-w-measure text-21 text-muted">It begins within a few minutes. The first address appears here.</p>}
          {freshness}
        </Headline>
        {isLoading ? <SkeletonLines count={8} /> : !hasNotStarted && <ErrorState explanation={explainError(error)} onRetry={retry} />}
      </Report>
    );
  }
  const { testnet, gate, mainnet } = launch;
  const next = nextStepOf(launch, answeredAt);
  return (
    <Report>
      {contact === "lost" ? (
        // Nobody should send anything because of an old answer.
        <Headline look={SILENT} title="Launch">
          <p className="max-w-measure text-21 text-muted">What you see below is its last answer. Don&apos;t send any funds until it is back.</p>
          {freshness}
        </Headline>
      ) : (
        <Headline look={next} title="Launch">
          <Meaning next={next} />
          {freshness}
          {next.funding !== null && <FundingAddress funding={next.funding} network={networks[next.funding.network]} />}
        </Headline>
      )}
      <Section title="Test network">
        <Steps explorerUrl={networks.testnet.explorerUrl} steps={testnet.steps} />
      </Section>
      <Section title="What mainnet requires">
        <p className="max-w-measure text-muted">
          {gate.checkedAt === null
            ? "Step T8 checks this version. The results appear here."
            : `Checked on ${dateText(gate.checkedAt)}, and again every 10 minutes.`}
        </p>
        {gate.items.length > 0 && <Checks items={gate.items} />}
      </Section>
      <Section title="Mainnet">
        <Steps explorerUrl={networks.mainnet.explorerUrl} steps={mainnet.steps} />
      </Section>
    </Report>
  );
}

function Meaning({ next: { warning, notes, step, failed, siteUrl } }: { next: NextStep }) {
  return (
    <>
      {warning !== null && (
        <p className="flex items-center gap-3 text-21 font-medium">
          <AlertIcon className="text-warn" />
          {warning}
        </p>
      )}
      {siteUrl !== null && (
        <p className="text-21">
          <ExternalLink href={siteUrl}>Open {new URL(siteUrl).host}</ExternalLink>
        </p>
      )}
      {notes.length > 0 && (
        <div className="grid max-w-measure gap-2 text-21 text-muted">
          {notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      )}
      {step !== null && <Current step={step} />}
      {failed.length > 0 && <Checks items={failed} />}
    </>
  );
}

function Current({ step: { id, label, state, detail } }: { step: LaunchStep }) {
  return (
    <div className="grid max-w-measure gap-1 border-l-2 border-line-strong pl-4 wrap-anywhere">
      <p>
        <span className="text-muted">{state === "needs_agent" ? "Stopped at" : "Now"} {id}: </span>
        <span className="font-medium">{label}</span>
      </p>
      {detail !== null && (
        <p className="text-muted">
          <LinkedText text={detail} />
        </p>
      )}
    </div>
  );
}
