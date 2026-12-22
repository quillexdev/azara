import type { Metadata } from "next";
import { ClaimPage } from "@/components/claim/claim-page.tsx";
import { ChainClock } from "@/components/ui/chain-clock.tsx";
import { chainTime } from "@/lib/chain-time.ts";
import { PAGES } from "@/lib/pages.ts";

export const metadata: Metadata = {
  title: "Claim",
  description: "See what an address is owed by every distributor on Azara, and claim it. Anyone can pay the gas, the funds always go to the recipient.",
  alternates: { canonical: PAGES.claim },
};

export default async function Claim({ searchParams }: { searchParams: Promise<{ address?: string | string[] }> }) {
  const { address } = await searchParams;
  return (
    <div className="page-width grid gap-8 pt-12 pb-18">
      <ChainClock at={chainTime(0)} />
      <h1 className="text-38">Claim</h1>
      <ClaimPage asked={typeof address === "string" && address !== "" ? address : null} />
    </div>
  );
}
