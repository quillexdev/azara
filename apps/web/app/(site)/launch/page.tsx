import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { robinhood } from "viem/chains";
import type { Networks } from "@/components/launch/networks.ts";
import { api } from "@/lib/api.ts";
import { chain } from "@/lib/chain.ts";
import { settings } from "@/lib/config.ts";
import { firstAnswer } from "@/lib/first-answer.ts";
import { getSite } from "@/lib/site.ts";

export const metadata: Metadata = {
  title: "Launch",
  description: "What happens next on the way to mainnet, and what it waits for.",
  robots: { index: false, follow: false },
};

const FRESH_SECONDS = 10;
const FAUCET = "https://faucet.testnet.chain.robinhood.com";

/** The rehearsal plays both networks on private chains, which nobody can look into. */
const isPublic = settings.explorerUrl !== null;

const networks: Networks = {
  testnet: { name: chain.name, chainId: chain.id, unit: "testnet ETH", explorerUrl: settings.explorerUrl, faucetUrl: isPublic ? FAUCET : null },
  mainnet: {
    name: robinhood.name, chainId: robinhood.id, unit: "ETH", explorerUrl: isPublic ? robinhood.blockExplorers.default.url : null, faucetUrl: null,
  },
};

export default async function LaunchPage() {
  // Next leaves out what production can't reach, so its files don't name the other network.
  if (process.env.NEXT_PUBLIC_APP_ENV !== "production") {
    const { LaunchView } = await import("@/components/launch/launch-view.tsx");
    const [first, { isMismatched }] = await Promise.all([firstAnswer(api.launch, { revalidate: FRESH_SECONDS }), getSite()]);
    return <LaunchView first={first} isMismatched={isMismatched} networks={networks} />;
  }
  notFound();
}
