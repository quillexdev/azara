"use client";

import { EmptyState } from "@/components/ui/empty-state.tsx";
import { SkeletonLines } from "@/components/ui/skeleton.tsx";
import { readAddress } from "@/lib/address.ts";
import { useWallet } from "@/lib/wallet.ts";
import { AddressForm } from "./address-form.tsx";
import { Payouts } from "./payouts.tsx";

/** `asked` is the address in the link. Without one, the page shows the payouts of the connected wallet. */
export function ClaimPage({ asked }: { asked: string | null }) {
  const { address: wallet, isRestoring } = useWallet();
  const account = asked === null ? wallet : readAddress(asked).address;
  return (
    <>
      <AddressForm asked={asked} wallet={wallet} />
      <div className="min-h-96">
        {account !== null ? (
          <Payouts account={account} key={account} />
        ) : isRestoring && asked === null ? (
          <SkeletonLines count={6} label="Looking for your wallet" />
        ) : (
          <EmptyState
            text="Anyone can claim for anyone. The funds always go to the address that is owed them."
            title="Enter an address to see its payouts."
          />
        )}
      </div>
    </>
  );
}
