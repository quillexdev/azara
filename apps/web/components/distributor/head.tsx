import type { DistributorResponse } from "@azara/protocol/api";
import type { ReactNode } from "react";
import { TitleAddress } from "@/components/domain/addresses.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { ButtonLink } from "@/components/ui/button-link.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { PAGES } from "@/lib/pages.ts";
import { CopyFundingAddress } from "./copy-funding-address.tsx";

/** Stands for ETH, which has no contract. */
const NATIVE = `0x${"0".repeat(40)}`;

export function DistributorHead({ distributor: { address, asset, profile } }: { distributor: DistributorResponse }) {
  const website = profile?.website ?? null;
  return (
    <header className="grid grid-cols-1 items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="grid grid-cols-1 gap-6">
        <div className="grid grid-cols-1 gap-2">
          <h1 className="text-38 wrap-anywhere">{profile?.name ?? <>Distributor <TitleAddress address={address} /></>}</h1>
          {profile !== null && <p className="text-15 text-muted">Name set by the issuer</p>}
        </div>
        {profile !== null && profile.description !== "" && (
          <p className="max-w-measure wrap-anywhere whitespace-pre-line">{profile.description}</p>
        )}
        <dl className="grid grid-cols-1 gap-y-2 sm:gap-y-1">
          <Fact label="Address">
            <AddressChip address={address} className="max-sm:py-1" isFull label="Distributor" />
          </Fact>
          <Fact label="Pays out">
            <span className="flex flex-wrap items-center gap-x-3 wrap-anywhere">
              {asset.symbol}
              {asset.address !== NATIVE && <AddressChip address={asset.address} label="Token" />}
            </span>
          </Fact>
          {website !== null && (
            <Fact label="Website">
              <ExternalLink className="inline-block min-h-11 py-2 wrap-anywhere" href={website}>
                {website.replace(/^https?:\/\//i, "").replace(/\/$/, "")}
              </ExternalLink>
            </Fact>
          )}
        </dl>
      </div>
      <div className="grid justify-items-start gap-4 lg:justify-items-stretch">
        {/* A button that can't be used has its reason below it. The button beside it keeps its height. */}
        <div className="flex flex-wrap items-start gap-3 lg:grid lg:[&_button]:w-full">
          <ButtonLink href={PAGES.claim}>Claim</ButtonLink>
          <CopyFundingAddress address={address} />
        </div>
        <p className="max-w-measure text-15 text-muted wrap-anywhere">
          Fund this address only with {asset.symbol} on Robinhood Chain. Other tokens are never paid out, and {asset.symbol} can&apos;t be
          taken back.
        </p>
      </div>
    </header>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-x-6">
      <dt className="text-15 text-muted sm:flex sm:min-h-11 sm:items-center">{label}</dt>
      <dd className="flex min-h-11 min-w-0 items-center">{children}</dd>
    </div>
  );
}
