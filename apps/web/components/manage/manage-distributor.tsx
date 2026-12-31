"use client";

import type { DistributorResponse } from "@azara/protocol/api";
import { CopyFundingAddress } from "@/components/distributor/copy-funding-address.tsx";
import { FundingNotes } from "@/components/distributor/funding-notes.tsx";
import { TitleAddress } from "@/components/domain/addresses.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { ButtonLink } from "@/components/ui/button-link.tsx";
import { Button } from "@/components/ui/button.tsx";
import { EmptyState } from "@/components/ui/empty-state.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { Link } from "@/components/ui/link.tsx";
import { SkeletonLines } from "@/components/ui/skeleton.tsx";
import { distributorPage, to } from "@/lib/pages.ts";
import { useKeptFocus } from "@/lib/use-kept-focus.ts";
import { useSite } from "@/lib/use-site.ts";
import { openWalletDialog, useWallet } from "@/lib/wallet.ts";
import { EpochSection } from "./epoch-section.tsx";
import { DueOperators, OperatorsSection } from "./operators-section.tsx";
import { AcceptSection, OwnershipSection } from "./ownership-section.tsx";
import { ProfileSection } from "./profile-section.tsx";
import { RulesSection } from "./rules-section.tsx";
import { Section } from "./section.tsx";
import { TokensSection } from "./tokens-section.tsx";
import { useManaged } from "./use-managed.ts";

/** Everything that the connected wallet may do with this distributor right now, and nothing else. */
export function ManageDistributor({ initial }: { initial: DistributorResponse }) {
  const { config } = useSite();
  const { address: wallet, isRestoring } = useWallet();
  const { distributor, onChain, isUnreachable, refresh } = useManaged(initial);
  const { heading, onFocus } = useKeptFocus();
  const { address, profile, asset, operators, roleDelay } = distributor;
  // Only the API knows the older factories, and what it says is about the operators that it has seen.
  const isRetired = operators.retired && onChain?.publisher === operators.publisher && onChain.attester === operators.attester;
  const operatorsSection = onChain !== undefined && (
    <OperatorsSection address={address} isRetired={isRetired} onChain={onChain} onChanged={refresh} roleDelay={roleDelay} />
  );

  return (
    <>
      <header className="grid justify-items-start gap-2">
        <h1 className="text-38 wrap-anywhere focus-visible:outline-none" ref={heading} tabIndex={-1}>Manage {profile?.name ?? <TitleAddress address={address} />}</h1>
        <div className="flex flex-wrap items-center gap-x-6">
          <AddressChip address={address} label="Distributor" />
          <ButtonLink className="-ml-4" href={distributorPage(address)} variant="quiet">Open the public page</ButtonLink>
        </div>
      </header>
      {/* Where a whole section goes away, the title of the page gets the focus. */}
      <div onFocus={onFocus}>
        {isUnreachable || config === null ? (
          <ErrorState onRetry={refresh} />
        ) : onChain === undefined || (wallet === null && isRestoring) ? (
          <SkeletonLines count={10} label="Reading the contract" />
        ) : wallet === onChain.owner ? (
          // Another owner starts with empty forms.
          <div key={wallet}>
            {isRetired && operatorsSection}
            <EpochSection config={config} distributor={distributor} onChain={onChain} onChanged={refresh} />
            <Section title="Funding address">
              <CopyFundingAddress address={address} />
              <FundingNotes distributor={distributor} />
            </Section>
            <RulesSection config={config} distributor={distributor} onChain={onChain} onChanged={refresh} />
            <ProfileSection distributor={distributor} onChanged={refresh} />
            <TokensSection address={address} asset={asset} onChanged={refresh} owner={wallet} />
            <OwnershipSection address={address} onChain={onChain} onChanged={refresh} />
            {!isRetired && operatorsSection}
          </div>
        ) : (
          <>
            {wallet !== null && wallet === onChain.pendingOwner ? (
              <AcceptSection address={address} onChain={onChain} onChanged={refresh} />
            ) : (
              <EmptyState
                action={wallet === null ? <Button onClick={openWalletDialog}>Connect wallet</Button> : undefined}
                text={
                  <>
                    Only its issuer can change it: <AddressChip address={onChain.owner} label="Issuer" />
                    <span className="block">
                      If that wallet can&apos;t connect here, read how to{" "}
                      <Link className="text-link" href={to("/docs/roles-and-limits#manage-without-this-website")}>manage a distributor without this website</Link>.
                    </span>
                  </>
                }
                title={wallet === null ? "Connect the wallet that owns this distributor." : "This wallet doesn't own this distributor."}
              />
            )}
            <DueOperators address={address} onChain={onChain} onChanged={refresh} />
          </>
        )}
      </div>
    </>
  );
}
