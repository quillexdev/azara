"use client";

import { EmptyState } from "@/components/ui/empty-state.tsx";
import { SkeletonLines } from "@/components/ui/skeleton.tsx";
import type { AddressReading } from "@/lib/address.ts";
import type { FirstPages } from "@/lib/claims/payouts.ts";
import type { First } from "@/lib/first-answer.ts";
import { useWallet } from "@/lib/wallet.ts";
import { AddressForm } from "./address-form.tsx";
import { Payouts } from "./payouts.tsx";

/** The address in a link, and what the server has read there. */
export type Asked = AddressReading & { text: string };

type Props = {
  /** Without one, the page shows the payouts of the connected wallet. */
  asked: Asked | null;
  /** The payouts of that address. */
  first: First<FirstPages> | null;
};

export function ClaimPage({ asked, first }: Props) {
  const { address: wallet, isRestoring } = useWallet();
  const account = asked === null ? wallet : asked.address;
  return (
    <>
      <AddressForm asked={asked} wallet={wallet} />
      <div className="min-h-96">
        {account !== null ? (
          <Payouts account={account} first={first} key={account} />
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
