import { isAddress } from "@azara/protocol";
import type { Asset, DistributorResponse, DistributorsResponse, DistributorSummary } from "@azara/protocol/api";
import { DistributorLink } from "@/components/domain/distributor-link.tsx";
import { recipientsText } from "@/components/domain/policy-text.ts";
import { EpochStatus } from "@/components/domain/statuses.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { ButtonLink } from "@/components/ui/button-link.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import { EmptyState } from "@/components/ui/empty-state.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { Link } from "@/components/ui/link.tsx";
import { Moment } from "@/components/ui/moment.tsx";
import { Pager } from "@/components/ui/pager.tsx";
import { api } from "@/lib/api.ts";
import { loadFrom, loadPart } from "@/lib/page-data.ts";
import type { Part } from "@/lib/page-data.ts";
import { distributorPage, epochPage, PAGES } from "@/lib/pages.ts";
import { symbolOf } from "./directory-answer.ts";
import { directoryPage } from "./directory-query.ts";
import type { DirectoryQuery } from "./directory-query.ts";

const CACHED = { revalidate: 10 };

type Found = Part<DistributorsResponse> & {
  /** The directory leaves out some distributors. Whoever knows the address of one still finds it. */
  unlisted: DistributorResponse | null;
};

export async function searchDirectory({ q, asset, sort, cursor }: DirectoryQuery): Promise<Found> {
  const page = await loadPart("the directory", () =>
    loadFrom(cursor, (from) => api.distributors({ q, asset, sort, cursor: from }, CACHED)),
  );
  const address = q.toLowerCase();
  if (page.data?.items.length !== 0 || !isAddress(address)) return { ...page, unlisted: null };
  const { data } = await loadPart(`distributor ${address}`, () => api.distributor(address, CACHED));
  // One that pays out another asset than the chosen one can be in the list all the same.
  return { ...page, unlisted: asset === undefined || data?.asset.address === asset ? data : null };
}

type Props = {
  query: DirectoryQuery;
  found: Found;
  assets: readonly Asset[];
};

/** One page of the directory, or why there is nothing in it. */
export function Directory({ query, found: { data, explanation, unlisted }, assets }: Props) {
  if (data === null) return <ErrorState explanation={explanation} />;
  const { items, nextCursor } = data;
  if (unlisted !== null) return <Unlisted assets={assets} distributor={unlisted} />;
  if (items.length === 0) return <NothingFound assets={assets} query={query} />;
  return (
    <div className="grid grid-cols-1 gap-6">
      <DataTable
        caption="Distributors"
        columns={[
          {
            header: "Distributor",
            isTitle: true,
            cell: ({ address, name }) => <DistributorLink address={address} href={distributorPage(address)} name={name} />,
          },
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
        first={query.cursor === undefined ? null : directoryPage(query)}
        label="Pages of distributors"
        next={nextCursor === null ? null : directoryPage(query, nextCursor)}
      />
    </div>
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

function NothingFound({ query: { q, asset, sort }, assets }: Omit<Props, "found">) {
  const all = (
    <ButtonLink href={directoryPage({ q: "", asset: undefined, sort })} variant="secondary">
      Show all distributors
    </ButtonLink>
  );
  if (q !== "") return <EmptyState action={all} text="Search by name, token symbol or address." title={`Nothing matches "${q}".`} />;
  if (asset !== undefined) return <EmptyState action={all} title={`No distributor pays out ${symbolOf(asset, assets)} yet.`} />;
  return (
    <EmptyState
      action={<ButtonLink href={PAGES.create}>Create a distributor</ButtonLink>}
      text="The first one will appear here as soon as it's created."
      title="No distributors yet."
    />
  );
}

function Unlisted({ distributor: { address, asset }, assets }: { distributor: DistributorResponse; assets: readonly Asset[] }) {
  const isChecked = assets.some((checked) => checked.address === asset.address);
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
