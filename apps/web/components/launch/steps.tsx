import type { LaunchStep } from "@azara/protocol/api";
import type { ReactNode } from "react";
import type { Look } from "@/components/status/headline.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { StatusTag } from "@/components/ui/status-tag.tsx";
import { countOf, dateText, isoText, shortHex } from "@/lib/format.ts";
import { LinkedText } from "./linked-text.tsx";
import type { GateItem } from "./next-step.ts";

const LOOKS: Record<LaunchStep["state"], Look> = {
  pending: { text: "Not started", tone: "neutral", glyph: "outline" },
  running: { text: "Running", tone: "leaf", glyph: "half" },
  waiting: { text: "Waiting", tone: "neutral", glyph: "half" },
  done: { text: "Done", tone: "leaf", glyph: "full" },
  needs_agent: { text: "Needs attention", tone: "danger", glyph: "cross" },
};

const PASSED: Look = { text: "Passed", tone: "leaf", glyph: "full" };
const FAILED: Look = { text: "Didn't pass", tone: "danger", glyph: "cross" };

/** The steps on one network. Their transactions are in the explorer of that network. */
export function Steps({ steps, explorerUrl }: { steps: readonly LaunchStep[]; explorerUrl: string | null }) {
  return (
    <ol className="border-t border-line">
      {steps.map(({ id, label, state, detail, startedAt, finishedAt, transactions }) => (
        <Row detail={detail} key={id} label={label} look={LOOKS[state]} mark={id}>
          {finishedAt !== null ? <Time at={finishedAt} /> : startedAt !== null && <Time at={startedAt} prefix="Since " />}
          {transactions.length > 0 && <Transactions explorerUrl={explorerUrl} hashes={transactions} />}
        </Row>
      ))}
    </ol>
  );
}

/** What has to be true before anything goes to mainnet, with its result. */
export function Checks({ items }: { items: readonly GateItem[] }) {
  return (
    <ul className="border-t border-line">
      {items.map(({ id, label, passed, detail }) => (
        <Row detail={detail} key={id} label={label} look={passed ? PASSED : FAILED} />
      ))}
    </ul>
  );
}

type RowProps = {
  /** Stands in front, for example the number of a step. */
  mark?: string;
  label: string;
  look: Look;
  detail: string | null;
  children?: ReactNode;
};

function Row({ mark, label, look: { text, ...look }, detail, children }: RowProps) {
  return (
    <li className="flex gap-4 border-b border-line py-4">
      {mark !== undefined && <span className="w-7 shrink-0 text-muted">{mark}</span>}
      <div className="flex min-w-0 flex-1 flex-col gap-x-8 gap-y-1 sm:flex-row sm:justify-between">
        <div className="grid min-w-0 max-w-measure gap-1 wrap-anywhere">
          <p className="font-medium">{label}</p>
          {detail !== null && detail !== "" && (
            <p className="max-w-measure text-15 text-muted">
              <LinkedText text={detail} />
            </p>
          )}
          {children}
        </div>
        <div className="shrink-0 max-sm:order-first">
          <StatusTag {...look}>{text}</StatusTag>
        </div>
      </div>
    </li>
  );
}

function Time({ at, prefix = "" }: { at: number; prefix?: string }) {
  return (
    <p className="text-15 text-muted">
      {prefix}
      <time dateTime={isoText(at)}>{dateText(at)}</time>
    </p>
  );
}

const HASH = "inline-flex min-h-11 items-center font-mono";

function Transactions({ hashes, explorerUrl }: { hashes: readonly string[]; explorerUrl: string | null }) {
  return (
    <p className="-my-2 flex flex-wrap items-center gap-x-4 text-15 text-muted">
      {countOf(hashes.length, "transaction")}
      {hashes.map((hash) =>
        explorerUrl === null ? (
          <span className={HASH} key={hash}>
            {shortHex(hash)}
          </span>
        ) : (
          <ExternalLink className={HASH} href={`${explorerUrl}/tx/${hash}`} key={hash}>
            {shortHex(hash)}
          </ExternalLink>
        ),
      )}
    </p>
  );
}
