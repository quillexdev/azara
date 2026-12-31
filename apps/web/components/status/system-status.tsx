"use client";

import type { StatsResponse, StatusResponse } from "@azara/protocol/api";
import type { ReactNode } from "react";
import { ENGINE_TEXT } from "@/components/content/values.ts";
import { TextWithAddresses } from "@/components/domain/addresses.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { Link } from "@/components/ui/link.tsx";
import { Moment } from "@/components/ui/moment.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { StatusTag } from "@/components/ui/status-tag.tsx";
import { shortAddress } from "@/lib/address.ts";
import { cx } from "@/lib/classes.ts";
import { settings } from "@/lib/config.ts";
import { explainError } from "@/lib/errors.ts";
import type { First } from "@/lib/first-answer.ts";
import { countText, dayText, durationText } from "@/lib/format.ts";
import { epochPage, to } from "@/lib/pages.ts";
import type { Contact } from "./contact.ts";
import { Freshness, Headline, SILENT } from "./headline.tsx";
import { Fact, Facts, Report, Section } from "./report.tsx";
import { blockText, headlineOf, lookOf, noEpochText, reportedText, SERVICES, shareText } from "./summary.ts";
import { useLive } from "./use-live.ts";
import type { Live } from "./use-live.ts";

type Props = { first: First<StatusResponse>; firstStats: First<StatsResponse> };

/** How Azara's services are doing, and how that changes while the page is open. */
export function SystemStatus({ first, firstStats }: Props) {
  const { data: status, contact, answeredAt, error, retry } = useLive("status", askStatus, first);
  const stats = useLive("stats", askStats, firstStats);
  const headline = status === undefined ? null : headlineOf(status, contact);
  if (contact === "none") {
    return (
      <Report>
        <Headline look={SILENT} title="Status">
          <Freshness answeredAt={answeredAt} contact={contact} />
        </Headline>
        <ErrorState explanation={explainError(error)} onRetry={retry} />
      </Report>
    );
  }
  return (
    <Report>
      <Headline look={headline} title="Status">
        {headline === null ? <Skeleton className="h-15 max-w-measure sm:h-7.5" /> : <p className="max-w-measure text-21 text-muted">{headline.note}</p>}
        <Freshness answeredAt={answeredAt} contact={contact} />
      </Headline>
      <Services contact={contact} status={status} />
      <div className="grid gap-x-12 gap-y-18 lg:grid-cols-2">
        <Chain status={status} />
        <Epochs stats={stats} status={status} />
      </div>
      {status !== undefined && <SecondEngine status={status} />}
    </Report>
  );
}

/** The first answer comes with the page, so the code that checks the next ones can come later. */
async function askStatus(signal: AbortSignal): Promise<StatusResponse> {
  const { api } = await import("@/lib/api.ts");
  return await api.status({ signal });
}

async function askStats(signal: AbortSignal): Promise<StatsResponse> {
  const { api } = await import("@/lib/api.ts");
  return await api.stats({ signal });
}

type Status = { status: StatusResponse | undefined };

/** A value of the answer, or its place while there is none. */
function valueOf(status: StatusResponse | undefined, read: (status: StatusResponse) => ReactNode): ReactNode {
  return status === undefined ? <Skeleton className="h-5 w-14 sm:w-24" /> : read(status);
}

function Services({ status, contact }: Status & { contact: Contact }) {
  return (
    <Section title="Services">
      <DataTable
        caption="Services"
        columns={[
          {
            header: "Service", isTitle: true,
            cell: ({ label, purpose }) => (
              <div className="pb-1 sm:py-1">
                <span className="block font-medium">{label}</span>
                <span className="block text-muted">{purpose}</span>
              </div>
            ),
          },
          {
            header: "State",
            cell: ({ name }) =>
              valueOf(status, (answer) => {
                const { text, ...look } = lookOf(name, answer, contact);
                return <StatusTag {...look}>{text}</StatusTag>;
              }),
          },
          { header: "Last report", cell: ({ name }) => valueOf(status, (answer) => reportedText(name, answer, contact)) },
          {
            header: "Version",
            cell: ({ name }) =>
              valueOf(status, ({ services }) => <Commit hash={services.find((service) => service.name === name)?.version ?? ""} />),
          },
        ]}
        rowKey={({ name }) => name}
        rows={SERVICES}
      />
    </Section>
  );
}

/** Leads to the source of this version. The first digits are enough to find it. */
function Commit({ hash }: { hash: string }) {
  if (!/^[0-9a-f]{40}$/.test(hash)) return "Unknown";
  const short = hash.slice(0, 7);
  return (
    <ExternalLink className="-my-1 inline-flex min-h-11 items-center font-mono whitespace-nowrap" href={`${settings.repoUrl}/commit/${short}`}>
      {short}
    </ExternalLink>
  );
}

function Chain({ status }: Status) {
  return (
    <Section title="Chain">
      <Facts>
        <Fact label="Latest block">{valueOf(status, ({ latestBlock }) => <Block number={latestBlock} />)}</Fact>
        <Fact label="Age of this block">
          {valueOf(status, ({ latestBlock, indexerLagSeconds }) => (latestBlock === "0" ? "None yet" : durationText(indexerLagSeconds)))}
        </Fact>
        <Fact label="Epochs use blocks up to">{valueOf(status, ({ safeBlock }) => <Block number={safeBlock} />)}</Fact>
      </Facts>
    </Section>
  );
}

/** Before the first one there are only words, and those have the typeface of words. */
function Block({ number }: { number: string }) {
  return <span className={cx(number !== "0" && "font-mono")}>{blockText(number)}</span>;
}

/** The place of the text is as large as the text: two lines on a phone, and one everywhere else. */
function LatestEpoch({ data, contact }: Live<StatsResponse>) {
  const latest = data?.latestOpenEpoch ?? null;
  if (latest === null) return noEpochText(data, contact) ?? <Skeleton className="h-[3em] w-72 sm:h-[1.5em] sm:w-96" />;
  const { distributor, epochId, claimableAt } = latest;
  return (
    <>
      <Link className="text-link" href={epochPage(distributor, epochId)}>
        <TextWithAddresses text={`Epoch ${epochId} of ${shortAddress(distributor)}`} />
      </Link>
      , open since <Moment at={claimableAt} />
    </>
  );
}

function Epochs({ status, stats }: Status & { stats: Live<StatsResponse> }) {
  return (
    <Section title="Epochs">
      <Facts>
        <Fact label="Latest epoch"><LatestEpoch {...stats} /></Fact>
        <Fact label="Opened on time">{valueOf(status, ({ metrics }) => shareText(metrics.onTimeEpochs, metrics.totalEpochs))}</Fact>
        <Fact label="Same result when computed again">
          {valueOf(status, ({ metrics }) => shareText(metrics.recomputeMatches, metrics.recomputeChecks))}
        </Fact>
        <Fact label="On hold now">{valueOf(status, ({ heldEpochs }) => countText(heldEpochs))}</Fact>
      </Facts>
    </Section>
  );
}

/** Only what the engine reports about itself. See docs/05 section 7. */
function SecondEngine({ status: { engine, attesterRpcIndependent } }: { status: StatusResponse }) {
  const provedAt = Date.parse(engine.provedAt ?? "");
  return (
    <Section title="Second engine">
      <p className="max-w-measure">
        {ENGINE_TEXT[engine.level]}{" "}
        <Link className="text-link" href={to("/security#how-each-result-is-checked")}>
          What is proved and what is tested
        </Link>
      </p>
      <Facts>
        <Fact label="It reads the chain through">
          {attesterRpcIndependent ? "A different provider than the publisher" : "The same provider as the publisher"}
        </Fact>
        <Fact label="Built from">
          <Commit hash={engine.sourceCommit} />
        </Fact>
        <Fact label="SHA-256 of the program">
          {/^[0-9a-f]{64}$/.test(engine.engineSha256) ? <span className="font-mono">{engine.engineSha256}</span> : "Unknown"}
        </Fact>
        {!Number.isNaN(provedAt) && <Fact label="Proofs checked on">{dayText(provedAt / 1_000)}</Fact>}
        {engine.axioms.length > 0 && <Fact label="The proofs take for granted">{engine.axioms.join(", ")}</Fact>}
      </Facts>
    </Section>
  );
}
