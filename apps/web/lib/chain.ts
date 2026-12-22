// The chain of this build, and a client that reads it straight from the visitor's browser. What
// is meant to catch a wrong answer of Azara's own server has to use this client, never the API.
import { createPublicClient, defineChain, http } from "viem";
import type { Chain, PublicClient, Transport } from "viem";
import { robinhood, robinhoodTestnet } from "viem/chains";
import { settings } from "./config.ts";

// Next replaces the variable while it builds, so production doesn't carry the other network along.
const known = process.env.NEXT_PUBLIC_APP_ENV === "production" ? robinhood : robinhoodTestnet;

/** The endpoints come from the settings, because the private chain shares its ID with the test network. */
export const chain: Chain = defineChain({
  id: known.id,
  name: known.name,
  nativeCurrency: known.nativeCurrency,
  contracts: known.contracts,
  rpcUrls: { default: { http: [settings.rpcUrl] } },
  ...(settings.explorerUrl === null
    ? {}
    : { blockExplorers: { default: { name: known.blockExplorers.default.name, url: settings.explorerUrl } } }),
});

export type ChainClient = PublicClient<Transport, Chain>;

export const publicClient: ChainClient = createPublicClient({
  chain,
  transport: http(settings.rpcUrl, { retryCount: 2, timeout: 10_000 }),
  // Reads that start in the same moment travel together.
  batch: { multicall: true },
  // A contract could answer with an address to ask instead. Nothing here needs that.
  ccipRead: false,
  pollingInterval: 1_000,
});
