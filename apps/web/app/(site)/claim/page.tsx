import type { Address } from "@azara/protocol";
import type { PayoutStatus } from "@azara/protocol/api";
import type { Metadata } from "next";
import { ClaimPage } from "@/components/claim/claim-page.tsx";
import { ChainClock } from "@/components/ui/chain-clock.tsx";
import { readAddress } from "@/lib/address.ts";
import { api } from "@/lib/api.ts";
import { chainTime } from "@/lib/chain-time.ts";
import { PAGE_SIZE } from "@/lib/claims/payouts.ts";
import type { FirstPages } from "@/lib/claims/payouts.ts";
import { firstAnswer } from "@/lib/first-answer.ts";
import type { First } from "@/lib/first-answer.ts";
import { PAGES } from "@/lib/pages.ts";

export const metadata: Metadata = {
  title: "Claim",
  description: "See what an address is owed by every distributor on Azara, and claim it. Anyone can pay the gas, the funds always go to the recipient.",
  alternates: { canonical: PAGES.claim },
};

/** After that, the page appears without them, and the browser asks. */
const PATIENCE_MS = 1_000;

/** With them, a phone doesn't have to wait for the scripts. No answer is used twice, or a claim could look undone. */
function firstPayouts(account: Address): Promise<First<FirstPages>> {
  return firstAnswer(async (options) => {
    const ask = (status: PayoutStatus) => api.accountPayouts(account, { status, limit: PAGE_SIZE[status] }, options);
    const [claimable, upcoming, claimed, expired] = await Promise.all([ask("claimable"), ask("upcoming"), ask("claimed"), ask("expired")]);
    return { claimable, upcoming, claimed, expired };
  }, { patienceMs: PATIENCE_MS });
}

export default async function Claim({ searchParams }: { searchParams: Promise<{ address?: string | string[] }> }) {
  const { address } = await searchParams;
  const text = typeof address === "string" ? address : "";
  const asked = text === "" ? null : { text, ...readAddress(text) };
  const account = asked?.address ?? null;
  return (
    <div className="page-width grid gap-8 pt-12 pb-18">
      <ChainClock at={chainTime(0)} />
      <h1 className="text-38">Claim</h1>
      <ClaimPage asked={asked} first={account === null ? null : await firstPayouts(account)} />
    </div>
  );
}
