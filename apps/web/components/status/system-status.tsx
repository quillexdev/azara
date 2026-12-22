"use client";

import type { StatusResponse } from "@azara/protocol/api";
import Link from "next/link";
import type { ReactNode } from "react";
import { ENGINE_TEXT } from "@/components/content/values.ts";
import { DataTable } from "@/components/ui/data-table.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { StatusTag } from "@/components/ui/status-tag.tsx";
import { api } from "@/lib/api.ts";
import { settings } from "@/lib/config.ts";
import { explainError } from "@/lib/errors.ts";
import { countText, dayText, durationText } from "@/lib/format.ts";
import { to } from "@/lib/pages.ts";
import type { Contact } from "./contact.ts";
import { Fact, Facts } from "./facts.tsx";
import { Freshness, Headline } from "./headline.tsx";
import { blockText, headlineOf, lookOf, reportedText, SERVICES, shareText } from "./summary.ts";
import { useLive } from "./use-live.ts";

/** How Azara's services are doing, and how that changes while the page is open. */
export function SystemStatus({ first }: { first: StatusResponse | null }) {
  const { data: status, contact, answeredAt, error, retry } = useLive("status", (signal) => api.status({ signal }), first);
  const headline = status === undefined ? null : headlineOf(status, contact);
  if (contact === "none") {
    return (
      <Page>
        <Headline look={{ text: "Azara's server isn't answering.", tone: "danger", glyph: "cross" }} title="Status">
          <Freshness answeredAt={answeredAt} contact={contact} />
        </Headline>
        <ErrorState explanation={explainError(error)} onRetry={retry} />
      </Page>
    );
  }
  return (
    <Page>
      <Headline look={headline} title="Status">
        {headline === null ? <Skeleton className="h-16 max-w-measure sm:h-8" /> : <p className="max-w-measure text-21 text-muted">{headline.note}</p>}
        <Freshness answeredAt={answeredAt} contact={contact} />
      </Headline>
      <Services contact={contact} status={status} />
      <div className="grid gap-x-12 gap-y-18 lg:grid-cols-2">
        <Chain status={status} />
        <Epochs status={status} />
      </div>
      {status !== undefined && <SecondEngine status={status} />}
    </Page>
  );
}

function Page({ children }: { children: ReactNode }) {
  return <div className="page-width grid gap-18 py-12 lg:py-18">{children}</div>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid content-start gap-4">
      <h2 className="text-28">{title}</h2>
      {children}
    </section>
  );
}

type Status = { status: StatusResponse | undefined };

/** A value of the answer, or its place while there is none. */
function valueOf(status: StatusResponse | undefined, read: (status: StatusResponse) => ReactNode): ReactNode {
  return status === undefined ? <Skeleton className="h-5 w-24" /> : read(status);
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
              <>
                <span className="block font-medium">{label}</span>
                <span className="block text-muted">{purpose}</span>
              </>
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
    <ExternalLink className="font-mono" href={`${settings.repoUrl}/commit/${short}`}>
      {short}
    </ExternalLink>
  );
}

function Chain({ status }: Status) {
  return (
    <Section title="Chain">
      <Facts>
        <Fact label="Latest block">{valueOf(status, ({ latestBlock }) => blockText(latestBlock))}</Fact>
        <Fact label="Age of this block">
          {valueOf(status, ({ latestBlock, indexerLagSeconds }) => (latestBlock === "0" ? "None yet" : durationText(indexerLagSeconds)))}
        </Fact>
        <Fact label="Epochs use blocks up to">{valueOf(status, ({ safeBlock }) => blockText(safeBlock))}</Fact>
      </Facts>
    </Section>
  );
}

function Epochs({ status }: Status) {
  return (
    <Section title="Epochs">
      <Facts>
        <Fact label="Opened on time">{valueOf(status, ({ metrics }) => shareText(metrics.onTimeEpochs, metrics.totalEpochs))}</Fact>
        <Fact label="Computed again with the same result">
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
          {attesterRpcIndependent ? "Another provider than the publisher" : "The same provider as the publisher"}
        </Fact>
        <Fact label="Built from">
          <Commit hash={engine.sourceCommit} />
        </Fact>
        <Fact label="SHA-256 of the program">
          <span className="font-mono">{engine.engineSha256}</span>
        </Fact>
        {!Number.isNaN(provedAt) && <Fact label="Proofs checked on">{dayText(provedAt / 1_000)}</Fact>}
        {engine.axioms.length > 0 && <Fact label="The proofs take for granted">{engine.axioms.join(", ")}</Fact>}
      </Facts>
    </Section>
  );
}
