import type { DistributorResponse } from "@azara/protocol/api";
import type { Metadata, Route } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import type { ReactNode } from "react";
import { Control } from "@/components/distributor/control.tsx";
import { EpochTable } from "@/components/distributor/epoch-table.tsx";
import { Figures } from "@/components/distributor/figures.tsx";
import { FundingTable } from "@/components/distributor/funding-table.tsx";
import { DistributorHead } from "@/components/distributor/head.tsx";
import { NextEpochSection } from "@/components/distributor/next-epoch-section.tsx";
import { forecastOf, runByAzara, servedBy } from "@/components/distributor/next-epoch.ts";
import { splitterForFunds } from "@/components/distributor/own-splitter.ts";
import { PendingChanges } from "@/components/distributor/pending-changes.tsx";
import { currentRules } from "@/components/distributor/rules.ts";
import { SplitterGroups } from "@/components/distributor/splitter-groups.tsx";
import { Strangers } from "@/components/distributor/strangers.tsx";
import { TitleAddress } from "@/components/domain/addresses.tsx";
import { PolicySentence } from "@/components/domain/policy-sentence.tsx";
import { policySentences } from "@/components/domain/policy-text.ts";
import { AutoRefresh } from "@/components/shell/auto-refresh.tsx";
import { ChainClock } from "@/components/ui/chain-clock.tsx";
import { EmptyState } from "@/components/ui/empty-state.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { Pager } from "@/components/ui/pager.tsx";
import { readAddress, shortAddress } from "@/lib/address.ts";
import { api } from "@/lib/api.ts";
import { chainTime } from "@/lib/chain-time.ts";
import { ApiError } from "@/lib/errors.ts";
import type { Explanation } from "@/lib/errors.ts";
import { NETWORK } from "@/lib/network.ts";
import { firstOf, loadFrom, loadPart } from "@/lib/page-data.ts";
import type { SearchParams } from "@/lib/page-data.ts";
import { distributorPage, to } from "@/lib/pages.ts";
import { getSite } from "@/lib/site.ts";

type Props = { params: Promise<{ address: string }>; searchParams: Promise<SearchParams> };

const CACHED = { revalidate: 10 };
const ROWS = 10;

function addressOf(text: string) {
  const { address } = readAddress(text);
  return address ?? notFound();
}

/** The title needs it as well as the page. Whatever isn't a distributor of Azara's factory answers with 404. */
const load = cache((text: string) => {
  const address = addressOf(text);
  return loadPart(`distributor ${address}`, () =>
    api.distributor(address, CACHED).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === "DISTRIBUTOR_NOT_FOUND") notFound();
      throw error;
    }),
  );
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const text = (await params).address;
  const [address, { data }] = [addressOf(text), await load(text)];
  const name = data?.profile?.name ?? "Distributor";
  return {
    title: `${name} ${shortAddress(address)}`,
    description: data === null ? "A distributor on Azara, with its rules, its epochs and its funds." : describe(data),
    alternates: { canonical: distributorPage(address) },
  };
}

function describe(distributor: DistributorResponse): string {
  const { asset, asOfTime } = distributor;
  const { policy, recipients } = currentRules(distributor, chainTime(asOfTime));
  const rules = policy === null ? [] : policySentences(policy, recipients, asset);
  return [`This distributor pays out ${asset.symbol} on ${NETWORK}.`, ...rules, "See its epochs, its funds, and who controls it."].join(" ");
}

export default async function DistributorPage({ params, searchParams }: Props) {
  const text = (await params).address;
  const address = addressOf(text);
  const query = await searchParams;
  const cursors = { epochs: firstOf(query.epochs), funding: firstOf(query.funding) };
  const lists = Promise.all([
    loadPart("the epochs", () => loadFrom(cursors.epochs, (cursor) => api.epochs(address, { cursor, limit: ROWS }, CACHED))),
    loadPart("the funds", () => loadFrom(cursors.funding, (cursor) => api.fundings(address, { cursor, limit: ROWS }, CACHED))),
  ]);
  const { data: distributor, explanation } = await load(text);
  if (distributor === null) {
    return (
      <div className="page-width grid grid-cols-1 gap-8 pt-12 pb-18">
        <h1 className="text-38">Distributor <TitleAddress address={address} /></h1>
        <ErrorState explanation={explanation} />
      </div>
    );
  }
  const [epochs, funding] = await lists;
  const { config } = await getSite();
  const { asset, splitters } = distributor;
  const served = servedBy(distributor, config);
  const servedLater = distributor.pendingOperators === null ? null : runByAzara(distributor.pendingOperators, config);
  const now = chainTime(distributor.asOfTime);
  const { policy, recipients, since } = currentRules(distributor, now);
  const { policyHash } = (since === null ? null : distributor.pendingPolicy) ?? distributor;
  // Otherwise the section about the next epoch says what stands in the way.
  const isOnItsWay = forecastOf(distributor, served) !== null;
  const destination = splitterForFunds(distributor) === null ? "the address of this distributor" : "this distributor or to its splitter";

  /** The link to another page of one list, while the other list stays where it is. */
  const pageOf = (list: keyof typeof cursors, cursor?: string): Route => {
    const given = Object.entries({ ...cursors, [list]: cursor }).filter((entry): entry is [string, string] => entry[1] !== undefined);
    const search = new URLSearchParams(given).toString();
    return to(`${distributorPage(address)}${search === "" ? "" : `?${search}`}#${list}`);
  };
  const pagerOf = (list: keyof typeof cursors, nextCursor: string | null) => (
    <Pager
      first={cursors[list] === undefined ? null : pageOf(list)}
      label={list === "epochs" ? "Pages of epochs" : "Pages of funds"}
      next={nextCursor === null ? null : pageOf(list, nextCursor)}
    />
  );

  return (
    <div className="page-width grid grid-cols-1 gap-18 pt-12 pb-18">
      <ChainClock at={now} />
      <AutoRefresh />
      <div className="grid grid-cols-1 gap-8">
        <DistributorHead distributor={distributor} />
        <PendingChanges distributor={distributor} now={now} rulesSince={since} served={served} servedLater={servedLater} />
        <Strangers assets={config?.assets ?? null} distributor={distributor} served={served} servedLater={servedLater} />
        <Figures distributor={distributor} />
      </div>
      <NextEpochSection
        distributor={distributor}
        last={cursors.epochs === undefined ? (epochs.data?.items[0] ?? null) : null}
        now={now}
        policy={policy}
        served={served}
      />
      <section aria-labelledby="rules" className="grid grid-cols-1 gap-x-12 gap-y-6 lg:grid-cols-[1fr_2fr]">
        <h2 className="text-28" id="rules">
          Rules
        </h2>
        {policy === null ? (
          <p className="max-w-measure">
            Nobody has published them yet. Only their hash is known: <span className="font-mono text-15 break-all">{policyHash}</span>
          </p>
        ) : (
          <PolicySentence asset={asset} policy={policy} recipients={recipients} />
        )}
      </section>
      <List explanation={epochs.explanation} id="epochs" title="Epochs">
        {epochs.data !== null &&
          (epochs.data.items.length === 0 ? (
            <EmptyState text={isOnItsWay ? "The first one comes after the first period with funds in it is over." : undefined} title="No epochs yet." />
          ) : (
            <>
              <EpochTable asset={asset} distributor={address} epochs={epochs.data.items} />
              {pagerOf("epochs", epochs.data.nextCursor)}
            </>
          ))}
      </List>
      <List
        explanation={funding.explanation}
        id="funding"
        text={`Every payment in ${asset.symbol} since the distributor was created. Funds that arrived before that are paid out too, but they don't appear here.`}
        title="Funding"
      >
        {funding.data !== null &&
          (funding.data.items.length === 0 ? (
            <EmptyState text={`Send ${asset.symbol} to ${destination}, from any wallet or contract.`} title="No funds yet." />
          ) : (
            <>
              <FundingTable asset={asset} fundings={funding.data.items} />
              {pagerOf("funding", funding.data.nextCursor)}
            </>
          ))}
      </List>
      {splitters.length > 0 && (
        <List
          id="splitters"
          text={`A splitter passes on a fixed share of what it receives. Only ${asset.symbol} is shared. Other tokens belong to the beneficiary. Anyone can release the funds that wait in it${served.publisher ? ", and Azara does it about once an hour when the amount is worth the gas" : ""}. The rest waits in the splitter until someone sends it to the beneficiary.`}
          title="Splitters"
        >
          <SplitterGroups distributor={distributor} />
        </List>
      )}
      <Control distributor={distributor} served={served} />
    </div>
  );
}

type ListProps = { id: string; title: string; text?: string; explanation?: Explanation | null; children: ReactNode };

/** One table of the page. When it can't be loaded, the others are still there. */
function List({ id, title, text, explanation = null, children }: ListProps) {
  return (
    <section aria-labelledby={id} className="grid grid-cols-1 gap-6">
      <div className="grid grid-cols-1 gap-3">
        <h2 className="scroll-mt-6 text-28" id={id}>
          {title}
        </h2>
        {text !== undefined && <p className="max-w-measure text-muted wrap-anywhere">{text}</p>}
      </div>
      {explanation === null ? children : <ErrorState explanation={explanation} />}
    </section>
  );
}
