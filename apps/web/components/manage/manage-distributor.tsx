"use client";

import type { DistributorResponse } from "@azara/protocol/api";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { ButtonLink } from "@/components/ui/button-link.tsx";
import { Button } from "@/components/ui/button.tsx";
import { EmptyState } from "@/components/ui/empty-state.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { SkeletonLines } from "@/components/ui/skeleton.tsx";
import { shortHex } from "@/lib/format.ts";
import { distributorPage } from "@/lib/pages.ts";
import { useSite } from "@/lib/use-site.ts";
import { openWalletDialog, useWallet } from "@/lib/wallet.ts";
import { EpochSection } from "./epoch-section.tsx";
import { DueOperators, OperatorsSection } from "./operators-section.tsx";
import { AcceptSection, OwnershipSection } from "./ownership-section.tsx";
import { ProfileSection } from "./profile-section.tsx";
import { RulesSection } from "./rules-section.tsx";
import { TokensSection } from "./tokens-section.tsx";
import { useManaged } from "./use-managed.ts";

/** Everything that the connected wallet may do with this distributor right now, and nothing else. */
export function ManageDistributor({ initial }: { initial: DistributorResponse }) {
  const { config } = useSite();
  const { address: wallet, isRestoring } = useWallet();
  const { distributor, onChain, isUnreachable, refresh } = useManaged(initial);
  const { address, profile, asset, roleDelay } = distributor;

  return (
    <>
      <header className="grid justify-items-start gap-2">
        <h1 className="text-38 wrap-anywhere">Manage {profile?.name ?? shortHex(address)}</h1>
        <div className="flex flex-wrap items-center gap-x-6">
          <AddressChip address={address} label="Distributor" />
          <ButtonLink className="-ml-4" href={distributorPage(address)} variant="quiet">Open the public page</ButtonLink>
        </div>
      </header>
      {isUnreachable || config === null ? (
        <ErrorState onRetry={refresh} />
      ) : onChain === undefined || (wallet === null && isRestoring) ? (
        <SkeletonLines count={10} label="Reading the contract" />
      ) : wallet === onChain.owner ? (
        // Another owner starts with empty forms.
        <div key={wallet}>
          <EpochSection distributor={distributor} onChain={onChain} onChanged={refresh} />
          <RulesSection config={config} distributor={distributor} onChain={onChain} onChanged={refresh} />
          <ProfileSection distributor={distributor} onChanged={refresh} />
          <TokensSection address={address} asset={asset} onChanged={refresh} owner={wallet} />
          <OwnershipSection address={address} onChain={onChain} onChanged={refresh} />
          <OperatorsSection address={address} onChain={onChain} onChanged={refresh} roleDelay={roleDelay} />
        </div>
      ) : (
        <div>
          {wallet !== null && wallet === onChain.pendingOwner ? (
            <AcceptSection address={address} onChain={onChain} onChanged={refresh} />
          ) : (
            <EmptyState
              action={wallet === null ? <Button onClick={openWalletDialog}>Connect wallet</Button> : undefined}
              text={<>Only its issuer can change it, which is <AddressChip address={onChain.owner} label="Issuer" /></>}
              title={wallet === null ? "Connect the wallet that owns this distributor." : "This wallet doesn't own this distributor."}
            />
          )}
          <DueOperators address={address} onChain={onChain} onChanged={refresh} />
        </div>
      )}
    </>
  );
}
