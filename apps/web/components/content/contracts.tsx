// The contracts and where they are, for the texts of content/. See content/README.md.
import type { ReactNode } from "react";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { chain } from "@/lib/chain.ts";
import { explorer, settings } from "@/lib/config.ts";
import { CONTRACTS_NOT_LIVE, SETTINGS_MISMATCH } from "@/lib/errors.ts";
import { getSite } from "@/lib/site.ts";
import { RepoLink } from "./network.tsx";
import { factoryOf } from "./values.ts";

function Line({ children }: { children: ReactNode }) {
  return <p className="my-4 max-w-measure">{children}</p>;
}

/** While the API doesn't answer. See `factoryOf`. */
function Unconfirmed() {
  return (
    <p className="my-4 max-w-measure text-15 text-muted">
      Azara&apos;s server isn&apos;t answering, so this address comes from the settings of this website.
    </p>
  );
}

export async function FactoryAddress() {
  const factory = factoryOf(await getSite());
  if (factory.address === null) return <Line>{factory.reason === "mismatch" ? SETTINGS_MISMATCH : "Not deployed yet."}</Line>;
  return (
    <>
      <Line>
        <AddressChip address={factory.address} isFull label="Factory address" />
      </Line>
      {!factory.isConfirmed && <Unconfirmed />}
      {settings.olderFactories.length > 0 && <Line>Azara has replaced its factory before. Older distributors come from:</Line>}
      {settings.olderFactories.map((address) => (
        <Line key={address}>
          <AddressChip address={address} isFull label="Older factory address" />
        </Line>
      ))}
    </>
  );
}

export function MulticallAddress() {
  const address = chain.contracts?.multicall3?.address;
  if (address === undefined) return null;
  return (
    <Line>
      <AddressChip address={address} isFull label="Multicall3 address" />
    </Line>
  );
}

const CONTRACTS: readonly { name: string; file: string; where: string | null }[] = [
  { name: "Factory", file: "AzaraFactory.sol", where: null },
  { name: "Distributor", file: "AzaraDistributor.sol", where: "Each project has its own" },
  { name: "Splitter", file: "RevenueSplitter.sol", where: "Each project that uses one has its own" },
];

export async function Contracts() {
  const factory = factoryOf(await getSite());
  if (factory.address === null) return <Line>{factory.reason === "mismatch" ? SETTINGS_MISMATCH : CONTRACTS_NOT_LIVE}</Line>;
  const { address, isConfirmed } = factory;
  const url = explorer.address(address);
  return (
    <div className="my-6">
      <DataTable
        caption="The contracts of Azara"
        columns={[
          { header: "Contract", isTitle: true, cell: ({ name }) => <span className="font-medium whitespace-nowrap">{name}</span> },
          { header: "Address", cell: ({ where }) => where ?? <AddressChip address={address} label="Factory address" /> },
          {
            header: "Source code",
            cell: ({ file, where }) => (
              <span className="flex flex-wrap gap-x-6 *:flex *:min-h-11 *:items-center max-sm:justify-end">
                <RepoLink path={`/blob/main/contracts/src/${file}`}>{file}</RepoLink>
                {where === null && url !== null && <ExternalLink href={`${url}?tab=contract`}>Explorer</ExternalLink>}
              </span>
            ),
          },
        ]}
        rowKey={({ name }) => name}
        rows={CONTRACTS}
      />
      {!isConfirmed && <Unconfirmed />}
    </div>
  );
}
