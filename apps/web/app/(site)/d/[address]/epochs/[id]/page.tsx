import type { Address } from "@azara/protocol";
import type { EpochResponse } from "@azara/protocol/api";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { branchOf, DRAWN_PAYOUTS } from "@/components/branch/branch.ts";
import { servedBy } from "@/components/distributor/next-epoch.ts";
import { EpochDetails } from "@/components/epoch/details.tsx";
import { EpochHead } from "@/components/epoch/head.tsx";
import { NoLedger } from "@/components/epoch/no-ledger.tsx";
import { payoutAnswer } from "@/components/epoch/payout-answer.ts";
import { PayoutTable } from "@/components/epoch/payouts.tsx";
import { timelineOf } from "@/components/epoch/timeline.ts";
import { EpochRecompute } from "@/components/recompute/epoch-recompute.tsx";
import { AutoRefresh } from "@/components/shell/auto-refresh.tsx";
import { Button } from "@/components/ui/button.tsx";
import { ChainClock } from "@/components/ui/chain-clock.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { Field, Input } from "@/components/ui/field.tsx";
import { Link } from "@/components/ui/link.tsx";
import { Pager } from "@/components/ui/pager.tsx";
import { SearchForm } from "@/components/ui/search-form.tsx";
import { Timeline } from "@/components/ui/timeline.tsx";
import { readAddress, shortAddress } from "@/lib/address.ts";
import { api } from "@/lib/api.ts";
import { chainTime } from "@/lib/chain-time.ts";
import { ApiError } from "@/lib/errors.ts";
import { amountText, countOf, periodText } from "@/lib/format.ts";
import { firstOf, loadFrom, loadPart } from "@/lib/page-data.ts";
import type { SearchParams } from "@/lib/page-data.ts";
import { epochPage, to } from "@/lib/pages.ts";
import { factsOf } from "@/lib/recompute/facts.ts";
import { readEpochId } from "@/lib/recompute/target.ts";
import type { EpochRef } from "@/lib/recompute/target.ts";
import { getSite } from "@/lib/site.ts";

type Params = { address: string; id: string };
type Props = { params: Promise<Params>; searchParams: Promise<SearchParams> };

const CACHED = { revalidate: 10 };
const ROWS = 25;
/** After these nothing changes anymore, apart from claims. */
const MOVING: readonly EpochResponse["status"][] = ["proposed", "stale", "review", "open"];

function readParams({ address: text, id: number }: Params): EpochRef {
  const [{ address }, id] = [readAddress(text), readEpochId(number)];
  return address === null || id === null ? notFound() : { distributor: address, id };
}

/** The title needs it as well as the page. */
const load = cache((distributor: Address, id: number) =>
  loadPart(`epoch ${id} of ${distributor}`, () =>
    api.epoch(distributor, id, CACHED).catch((error: unknown) => {
      if (error instanceof ApiError && (error.code === "EPOCH_NOT_FOUND" || error.code === "DISTRIBUTOR_NOT_FOUND")) notFound();
      throw error;
    }),
  ),
);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { distributor, id } = readParams(await params);
  const { data } = await load(distributor, id);
  return {
    title: `Epoch ${id} of ${data?.distributorName ?? "distributor"} ${shortAddress(distributor)}`,
    description: data === null ? "One payout round of a distributor on Azara, with every payout and a way to recompute it." : describe(data),
    alternates: { canonical: epochPage(distributor, id) },
  };
}

function describe({ recipients, pool, asset, periodStart, periodEnd }: EpochResponse): string {
  const amount = `${amountText(pool, asset.decimals).short} ${asset.symbol}`;
  return `${countOf(recipients, "recipient")} and a pool of ${amount} for the period ${periodText(periodStart, periodEnd)}. Look up any payout, or recompute all of them in your own browser.`;
}

export default async function EpochPage({ params, searchParams }: Props) {
  const ref = readParams(await params);
  const { distributor: address, id } = ref;
  const query = await searchParams;
  const typed = (firstOf(query.account) ?? "").trim();
  const wanted = typed === "" ? null : readAddress(typed);
  const account = wanted?.address ?? undefined;
  const cursor = account === undefined ? firstOf(query.cursor) : undefined;

  const parts = Promise.all([
    loadPart(`distributor ${address}`, () => api.distributor(address, CACHED)),
    loadPart("the largest payouts", () => api.payouts(address, id, { limit: DRAWN_PAYOUTS }, CACHED)),
    loadPart("the payouts", () => loadFrom(cursor, (from) => api.payouts(address, id, { account, cursor: from, limit: ROWS }, CACHED))),
    getSite(),
  ]);
  const { data: epoch, explanation } = await load(address, id);
  if (epoch === null) {
    return (
      <div className="page-width grid grid-cols-1 gap-8 pt-12 pb-18">
        <h1 className="text-38">Epoch {id}</h1>
        <ErrorState explanation={explanation} />
      </div>
    );
  }
  const [{ data: distributor }, largest, payouts, { config }] = await parts;
  const isServed = distributor === null ? null : servedBy(distributor, config).publisher;
  const facts = factsOf(epoch);
  const page = epochPage(address, id);
  const nextCursor = payouts.data?.nextCursor ?? null;

  return (
    <div className="page-width grid grid-cols-1 gap-18 pt-8 pb-18">
      <ChainClock at={chainTime(epoch.asOfTime)} />
      {MOVING.includes(epoch.status) && <AutoRefresh />}
      <div className="grid grid-cols-1 gap-8">
        <EpochHead epoch={epoch} isServed={isServed} times={distributor} />
        <Timeline items={timelineOf(epoch, distributor)} label="What happened to this epoch" />
      </div>
      <EpochRecompute
        branch={largest.data === null || largest.data.items.length === 0 ? null : branchOf(epoch, largest.data.items)}
        epoch={ref}
        facts={facts}
        recipients={epoch.recipients}
        startsNow={firstOf(query.recompute) === "1"}
      >
        <NoLedger epoch={epoch} isServed={isServed} />
      </EpochRecompute>
      {epoch.ledgerBytes !== null && (
        <section aria-labelledby="payouts" className="grid grid-cols-1 gap-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="grid gap-3">
              <h2 className="scroll-mt-6 text-28" id="payouts">
                Payouts
              </h2>
              <p className="max-w-measure text-muted">
                {countOf(epoch.recipients, "payout")}
                {epoch.recipients > 1 && ", the largest first"}.
                {epoch.policy?.mode === "holders-twab" && (
                  <>
                    {" "}
                    The pool is split in proportion to the average balances.{" "}
                    <Link className="text-link" href={to("/docs/how-shares-are-calculated")}>
                      How shares are calculated
                    </Link>
                  </>
                )}
              </p>
            </div>
            {/* A form and not a link, because whoever follows a link expects a page. */}
            <form action={`${page}/payouts.csv`} method="get">
              <Button type="submit" variant="secondary">
                Download CSV
              </Button>
            </form>
          </div>
          {(epoch.recipients > ROWS || typed !== "") && (
            <SearchForm
              action={to(`${page}#payouts`)}
              answer={payouts.data === null || wanted?.address === null ? null : payoutAnswer(epoch, account, payouts.data.items)}
              className="grid max-w-reading grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 [&>button]:col-start-2 [&>button]:row-start-2"
              label="Payouts"
              shown={typed === "" ? "" : new URLSearchParams({ account: typed }).toString()}
              submit="Search"
            >
              {/* Its parts stand in the grid of the form, so the button stays next to the input when an error appears below. */}
              <Field className="contents! [&>*]:col-start-1" error={wanted?.problem} label="Find an address">
                {(control) => <Input {...control} defaultValue={typed} isMono name="account" placeholder="0x" spellCheck={false} />}
              </Field>
            </SearchForm>
          )}
          {payouts.data === null ? (
            <ErrorState explanation={payouts.explanation} />
          ) : payouts.data.items.length === 0 ? (
            <p className="border-y border-line py-6">
              <span className="block max-w-measure">
                This address has no payout in this epoch.
                {epoch.policy?.mode === "fixed-split" && " The rules pay a fixed list of addresses."}
                {epoch.policy?.mode === "holders-twab" && " It may not have held the token, it may be excluded, or its share was too small to pay."}
              </span>
            </p>
          ) : (
            <PayoutTable epoch={epoch} payouts={payouts.data.items} token={facts.token} />
          )}
          <Pager
            first={account === undefined && cursor === undefined ? null : to(`${page}#payouts`)}
            firstText={account === undefined ? undefined : "Show all payouts"}
            label="Pages of payouts"
            next={nextCursor === null ? null : to(`${page}?${new URLSearchParams({ cursor: nextCursor }).toString()}#payouts`)}
          />
        </section>
      )}
      <EpochDetails epoch={epoch} />
    </div>
  );
}
