import { isAddress } from "@azara/protocol";
import type { Asset, DistributorSummary } from "@azara/protocol/api";
import Link from "next/link";
import type { ReactNode } from "react";
import { recipientsText } from "@/components/domain/policy-text.ts";
import { EpochStatus } from "@/components/domain/statuses.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { ButtonLink } from "@/components/ui/button-link.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import { EmptyState } from "@/components/ui/empty-state.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { Moment } from "@/components/ui/moment.tsx";
import { Pager } from "@/components/ui/pager.tsx";
import { api } from "@/lib/api.ts";
import { cx } from "@/lib/classes.ts";
import { shortHex } from "@/lib/format.ts";
import { loadFrom, loadPart } from "@/lib/page-data.ts";
import { distributorPage, epochPage, PAGES } from "@/lib/pages.ts";
import { directoryPage } from "./directory-query.ts";
import type { DirectoryQuery } from "./directory-query.ts";

const CACHED = { revalidate: 10 };

type Props = {
  query: DirectoryQuery;
  assets: readonly Asset[];
};

/** One page of the directory, or why there is nothing in it. */
export async function Directory({ query, assets }: Props) {
  const { q, asset, sort, cursor } = query;
  const { data, explanation } = await loadPart("the directory", () =>
    loadFrom(cursor, (from) => api.distributors({ q, asset, sort, cursor: from }, CACHED)),
  );
  if (data === null) return <ErrorState explanation={explanation} />;
  const { items, nextCursor } = data;
  if (items.length === 0) return <NothingFound assets={assets} query={query} />;
  return (
    <div className="grid grid-cols-1 gap-6">
      <DataTable
        caption="Distributors"
        columns={[
          { header: "Distributor", isTitle: true, cell: (item) => <Name {...item} /> },
          { header: "Asset", cell: (item) => <span className="whitespace-nowrap">{item.asset.symbol}</span> },
          { header: "Recipients", cell: ({ recipients }) => recipientsText(recipients) },
          { header: "Claimed", isNumber: true, cell: ({ claimed, asset: paid }) => <Amount asset={paid} isCompact value={claimed} /> },
          { header: "Last epoch", cell: (item) => <LastEpoch {...item} /> },
          // Not "Next epoch": whether one comes then depends on its funds and its operators.
          { header: "Period ends", isNumber: true, cell: ({ nextPeriodEnd }) => <PeriodEnd at={nextPeriodEnd} /> },
        ]}
        isWide
        rowKey={({ address }) => address}
        rows={items}
      />
      <Pager
        first={cursor === undefined ? null : directoryPage(query)}
        label="Pages of distributors"
        next={nextCursor === null ? null : directoryPage(query, nextCursor)}
      />
    </div>
  );
}

/** Anybody can use any name, so the address always stands next to it. */
function Name({ address, name }: DistributorSummary) {
  return (
    <Link className="group/name flex min-h-11 flex-col justify-center as-list:pb-1" href={distributorPage(address)} prefetch={false}>
      {name !== null && <span className="font-medium group-hover/name:text-leaf group-hover/name:underline">{name}</span>}
      <span className={cx("font-mono whitespace-nowrap", name === null ? "group-hover/name:text-leaf group-hover/name:underline" : "text-13 text-muted")}>
        {shortHex(address)}
      </span>
    </Link>
  );
}

/** The number and the status are one link, because the number alone is too small for a finger. */
function LastEpoch({ address, lastEpoch }: DistributorSummary) {
  if (lastEpoch === null) return <span className="text-muted">None yet</span>;
  const { id, status } = lastEpoch;
  return (
    <Link
      className="group/epoch inline-flex min-h-11 items-center gap-x-3 md:max-lg:flex-col md:max-lg:items-start md:max-lg:justify-center"
      href={epochPage(address, id)}
      prefetch={false}
    >
      <span className="text-link group-hover/epoch:decoration-2 lg:min-w-8">
        <span className="sr-only">Epoch </span>
        {id}
      </span>
      <EpochStatus status={status} />
    </Link>
  );
}

function PeriodEnd({ at }: { at: number | null }) {
  if (at === null) return "Not known";
  return (
    <span className="max-lg:whitespace-normal">
      <Moment at={at} />
    </span>
  );
}

// ------------------------------------------------------ nothing to show

async function NothingFound({ query, assets }: Props) {
  const { q, asset, sort } = query;
  const all = (
    <ButtonLink href={directoryPage({ q: "", asset: undefined, sort })} variant="secondary">
      Show all distributors
    </ButtonLink>
  );
  if (q !== "") {
    const unlisted = await findUnlisted(q, assets);
    if (unlisted !== null) return unlisted;
    return <EmptyState action={all} text="Search by name, token symbol or address." title={`Nothing matches "${q}".`} />;
  }
  if (asset !== undefined) {
    const symbol = assets.find(({ address }) => address === asset)?.symbol ?? "this asset";
    return <EmptyState action={all} title={`No distributor pays out ${symbol} yet.`} />;
  }
  return (
    <EmptyState
      action={<ButtonLink href={PAGES.create}>Create a distributor</ButtonLink>}
      text="The first one will appear here as soon as it's created."
      title="No distributors yet."
    />
  );
}

/** The directory leaves out some distributors. Whoever knows the address of one still finds it. */
async function findUnlisted(q: string, assets: readonly Asset[]): Promise<ReactNode> {
  const address = q.toLowerCase();
  if (!isAddress(address)) return null;
  const { data } = await loadPart(`distributor ${address}`, () => api.distributor(address, CACHED));
  if (data === null) return null;
  const isChecked = assets.some((asset) => asset.address === data.asset.address);
  return (
    <EmptyState
      action={
        <ButtonLink href={distributorPage(address)} variant="secondary">
          Open the distributor
        </ButtonLink>
      }
      text={isChecked ? "The list leaves it out, but its page is open to everyone." : "It pays out an asset that Azara hasn't checked."}
      title="This distributor isn't listed."
    />
  );
}
