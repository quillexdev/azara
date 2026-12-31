"use client";

import type { Hex } from "@azara/protocol";
import type { ComponentProps, Ref } from "react";
import { Button } from "@/components/ui/button.tsx";
import { CodeBlock } from "@/components/ui/code-block.tsx";
import { Disclosure } from "@/components/ui/disclosure.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { HashCompare } from "@/components/ui/hash-compare.tsx";
import { HashChip } from "@/components/ui/hash-chip.tsx";
import { CheckIcon, CrossIcon } from "@/components/ui/icons.tsx";
import { Link } from "@/components/ui/link.tsx";
import { cx } from "@/lib/classes.ts";
import { countOf } from "@/lib/format.ts";
import { to } from "@/lib/pages.ts";
import type { Computation, Outcome } from "@/lib/recompute/run.ts";
import type { EpochRef } from "@/lib/recompute/target.ts";
import { missingText, reportUrl, STATUS_NOTES, timeText, titleOf, tooLargeText, verdictOf, verifyCommand } from "@/lib/recompute/words.ts";
import { ComparisonTable } from "./comparison-table.tsx";
import { YourShare } from "./your-share.tsx";

const COMMAND_LINE = to("/docs/recompute-from-the-command-line");

/** Goes to the first words of the result. The hashes and tables below them fill more than a phone. */
type FirstWords = { ref?: Ref<HTMLDivElement> };

/** What a recompute has found out, for whatever it was that somebody wanted to recompute. */
export function RecomputeResult({ outcome, isFile, ref }: FirstWords & { outcome: Outcome; isFile: boolean }) {
  switch (outcome.kind) {
    case "computed":
      return <Computed isFile={isFile} outcome={outcome} ref={ref} />;
    case "missing":
      return <Title kind="wrong" ref={ref} text={missingText(outcome.missing, outcome.epoch)} title={titleOf(outcome, isFile)} />;
    case "not-a-ledger":
      return (
        <Title
          kind="wrong"
          ref={ref}
          text="The first lines don't look like the ones of a ledger. The page of an epoch offers its ledger as a download after a recompute."
          title={titleOf(outcome, isFile)}
        />
      );
    case "too-large":
      return <TooLarge bytes={outcome.bytes} epoch={outcome.epoch} isFile={isFile} ref={ref} />;
  }
}

/** Why there is no result. It comes right after the steps, and shares the line at their end. */
export function RecomputeError({ ref, ...props }: FirstWords & ComponentProps<typeof ErrorState>) {
  return (
    <div className="-mt-6 scroll-my-4 *:border-t-0" ref={ref}>
      <ErrorState {...props} />
    </div>
  );
}

/** Also stands in the place of the button, when the size is known from the start. */
export function TooLarge({ bytes, epoch, isFile = false, ref }: FirstWords & { bytes: number; epoch: EpochRef; isFile?: boolean }) {
  return (
    <div className="grid scroll-my-4 grid-cols-1 gap-4" ref={ref}>
      <p className="max-w-measure">{tooLargeText(bytes)}</p>
      <CodeBlock code={verifyCommand(epoch, isFile)} label="Command" />
      <p>
        <Link className="text-link -my-3 inline-block py-3" href={COMMAND_LINE}>
          How to install the command line tool
        </Link>
      </p>
    </div>
  );
}

type TitleProps = FirstWords & { title: string; text: string; note?: string | undefined; kind: "right" | "wrong" | "neutral" };

function Title({ title, text, note, kind, ref }: TitleProps) {
  return (
    <div className="grid scroll-my-4 grid-cols-1 gap-2" ref={ref}>
      <div className={cx("flex items-center gap-2", kind === "right" && "text-leaf", kind === "wrong" && "text-danger")}>
        {kind === "right" && <CheckIcon className="size-7" />}
        {kind === "wrong" && <CrossIcon className="size-7" />}
        <p className="text-28 font-bold">{title}</p>
      </div>
      <p className="max-w-measure">{text}</p>
      {note !== undefined && <p className="max-w-measure">{note}</p>}
    </div>
  );
}

function Computed({ outcome, isFile, ref }: FirstWords & { outcome: Computation; isFile: boolean }) {
  const { computed, comparisons, facts, milliseconds, isMatch, status } = outcome;
  const { title, text, isReportable } = verdictOf(outcome, isFile);
  const hasRecipients = comparisons?.some(({ value }) => value === "recipients") ?? true;
  return (
    <div className="grid grid-cols-1 gap-6">
      <Title
        kind={isMatch === null ? "neutral" : isMatch ? "right" : "wrong"}
        note={status === null ? undefined : STATUS_NOTES[status]}
        ref={ref}
        text={text}
        title={title}
      />
      <Hashes outcome={outcome} />
      {computed.result !== null && (
        <p>
          {countOf(computed.result.payouts.length, "payout")} computed in {timeText(milliseconds)}.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 empty:hidden">
        {!isFile && <DownloadLedger outcome={outcome} />}
        {isReportable && <ExternalLink className="inline-flex min-h-11 items-center" href={reportUrl(outcome)}>Report it on GitHub</ExternalLink>}
      </div>
      {isMatch === true && <YourShare outcome={outcome} />}
      {comparisons !== null && (
        <Disclosure summary="Everything that was compared">
          <div className="grid grid-cols-1 gap-4">
            <ComparisonTable asset={facts?.asset ?? null} comparisons={comparisons} />
            {!hasRecipients && computed.result !== null && (
              <p className="max-w-measure text-15 text-muted">
                The number of recipients isn&apos;t among them, because your browser didn&apos;t find the transaction that names it.
              </p>
            )}
          </div>
        </Disclosure>
      )}
      {isMatch === true && (
        <p className="max-w-measure text-15 text-muted">
          A match shows that this ledger is the one whose hash is stored on chain, and that the root follows from it. It doesn&apos;t
          show that the ledger is complete. Checking that is the attester&apos;s job.{" "}
          <Link className="text-link" href={to("/docs/recompute-from-the-command-line#what-a-match-tells-you-and-what-it-doesnt")}>
            What a match tells you
          </Link>
        </p>
      )}
    </div>
  );
}

function Hashes({ outcome: { computed, comparisons, isMatch } }: { outcome: Computation }) {
  if (comparisons === null) {
    return (
      <dl className="grid grid-cols-1 gap-3">
        {computed.result !== null && <Hash hash={computed.result.root} label="Root" />}
        <Hash hash={computed.hash} label="Ledger hash" />
      </dl>
    );
  }
  // After a match one pair is enough. Otherwise both show where the difference begins.
  const pairs = comparisons.filter(({ value }) => value === "root" || (value === "hash" && !isMatch));
  return pairs.map(({ value, onChain, computed: own }) => {
    const name = value === "root" ? "Root" : "Ledger hash";
    return (
      <HashCompare
        first={{ label: `${name} on chain`, hash: onChain as Hex }}
        key={value}
        second={{ label: `${name} in your browser`, hash: own as Hex }}
      />
    );
  });
}

function Hash({ label, hash }: { label: string; hash: Hex }) {
  return (
    <div>
      <dt className="text-15 text-muted">{label}</dt>
      <dd>
        <HashChip hash={hash} label={label} />
      </dd>
    </div>
  );
}

/** The very bytes that this browser has computed from, not another download. */
function DownloadLedger({ outcome: { epoch, ledger } }: { outcome: Computation }) {
  const save = () => {
    const url = URL.createObjectURL(new Blob([new Uint8Array(ledger)], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `epoch-${epoch.id}.ledger`;
    link.click();
    // Some browsers read the file only after this function has ended.
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 60_000);
  };
  return (
    <Button onClick={save} variant="secondary">
      Download ledger
    </Button>
  );
}
