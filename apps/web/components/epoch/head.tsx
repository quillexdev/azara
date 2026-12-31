import type { EpochResponse } from "@azara/protocol/api";
import type { ReactNode } from "react";
import { EpochStatus } from "@/components/domain/statuses.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { Countdown } from "@/components/ui/countdown.tsx";
import { Link } from "@/components/ui/link.tsx";
import { Moment } from "@/components/ui/moment.tsx";
import { shortAddress } from "@/lib/address.ts";
import { countOf, countText, durationText, percentText, periodText } from "@/lib/format.ts";
import { distributorPage, PAGES, to } from "@/lib/pages.ts";
import { unopenedText } from "./timeline.ts";
import type { Times } from "./timeline.ts";

type Props = {
  epoch: EpochResponse;
  times: Times;
  /** Whether Azara's publisher serves this distributor. Null when nobody knows. */
  isServed: boolean | null;
};

export function EpochHead({ epoch, times, isServed }: Props) {
  const { id, status, distributor, distributorName, periodStart, periodEnd, periodsCovered } = epoch;
  return (
    <header className="grid grid-cols-1 gap-6">
      <div className="grid grid-cols-1 gap-3">
        <p>
          <Link className="text-link inline-flex min-h-11 items-center wrap-anywhere" href={distributorPage(distributor)}>
            <span>
              {distributorName ?? "Distributor"} <span className="font-mono text-15 whitespace-nowrap">{shortAddress(distributor)}</span>
            </span>
          </Link>
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h1 className="text-38">Epoch {id}</h1>
          <EpochStatus status={status} />
        </div>
        <p className="text-21">
          {periodText(periodStart, periodEnd)}
          {periodsCovered > 1 && <span className="text-muted">, covers {countOf(periodsCovered, "period")}</span>}
        </p>
        <p className="max-w-measure">
          <StatusText epoch={epoch} isServed={isServed} times={times} />
        </p>
        {status === "cancelled" && (
          <p>
            <Link className="text-link -my-3 inline-block py-3" href={to("/docs/lifecycle-of-an-epoch#when-an-epoch-is-stopped")}>
              What happens when an epoch is stopped
            </Link>
          </p>
        )}
      </div>
      <EpochFigures epoch={epoch} />
    </header>
  );
}

function StatusText({ epoch: { status, claimableAt, expiresAt, review }, times, isServed }: Props) {
  switch (status) {
    case "proposed":
      return "The publisher has proposed this epoch. The attester hasn't confirmed it yet.";
    case "stale":
      return (
        <>
          The attester didn&apos;t confirm it {times === null ? "in time" : `within ${durationText(times.staleAfter)}`}, so anyone can cancel it.
          {isServed === true && " Azara does so by itself and proposes the period again."}
        </>
      );
    case "review":
      return (
        <>
          {/* Nobody can tell what the attester of a stranger has compared. */}
          {review?.verdict === "attested" ? "The attester reached the same result." : "The attester has confirmed it."} The issuer can still stop the
          epoch.
          {claimableAt !== null && (
            <>
              {" "}
              Claims open in <Countdown className="font-medium" doneText="a moment" to={claimableAt} />.
            </>
          )}
        </>
      );
    case "open":
      return (
        <>
          Recipients can{" "}
          <Link className="text-link" href={PAGES.claim}>
            claim
          </Link>
          {expiresAt !== null && (
            <>
              {" "}
              until <Moment at={expiresAt} />
            </>
          )}
          . Nobody can stop the epoch anymore.
        </>
      );
    case "ended":
      return "The claim window is over, so claims no longer work.";
    case "closed":
      return "The claim window is over. What nobody claimed has been released for a later epoch.";
    case "cancelled":
      return "The epoch was stopped before claims opened, and its funds went back to the pool.";
  }
}

function EpochFigures({ epoch: { asset, pool, recipients, status, claimed, claimedCount, total } }: { epoch: EpochResponse }) {
  const unopened = unopenedText(status);
  return (
    <dl className="grid grid-cols-1 gap-x-12 gap-y-6 border-y border-line py-6 sm:grid-cols-[3fr_2fr_3fr] sm:gap-0 sm:divide-x sm:divide-line">
      <Figure label="Pool">
        <Amount asset={asset} className="whitespace-normal!" value={pool} />
      </Figure>
      <Figure label="Recipients">{countText(recipients)}</Figure>
      <Figure label={unopened === null ? `Claimed by ${countOf(claimedCount, "recipient")}` : "Claims"}>
        {unopened ?? percentText(BigInt(claimed), BigInt(total))}
      </Figure>
    </dl>
  );
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col-reverse justify-end gap-1 sm:px-6 sm:first:pl-0 sm:last:pr-0">
      <dt className="text-15 text-muted">{label}</dt>
      <dd className="text-28 font-bold">{children}</dd>
    </div>
  );
}
