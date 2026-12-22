// Connections to the chain. Several URLs can back one client: when the first one
// fails, the next one answers.
import { setTimeout as sleep } from "node:timers/promises";
import { createPublicClient, fallback, http } from "viem";
import type { Chain, PublicClient, Transport } from "viem";
import { robinhood, robinhoodTestnet } from "viem/chains";

const CHAINS: readonly Chain[] = [robinhood, robinhoodTestnet];
const TIMEOUT_MS = 20_000;

/** Both public RPCs kept this pace for a minute, but answer bursts with 429. See reports/run-1/S1.md. */
export const PUBLIC_RPC_PACE = 5;

export function chainById(chainId: number): Chain {
  const chain = CHAINS.find(({ id }) => id === chainId);
  if (chain === undefined) throw new Error(`chain ${chainId} is not supported`);
  return chain;
}

/** Lets callers through one by one, evenly spread, in the order they asked. */
export function createPacer(perSecond: number): () => Promise<void> {
  let free = 0;
  return async () => {
    const now = performance.now();
    const turn = Math.max(now, free);
    free = turn + 1000 / perSecond;
    if (turn > now) await sleep(turn - now);
  };
}

/** An HTTP transport that never sends more than `perSecond` requests per second. */
export function pacedHttp(url: string, perSecond: number, retryCount = 0): Transport {
  const pace = createPacer(perSecond);
  const connect = http(url, { retryCount, timeout: TIMEOUT_MS });
  return (options) => {
    const transport = connect(options);
    const request: typeof transport.request = async (...args) => {
      await pace();
      return await transport.request(...args);
    };
    return { ...transport, request };
  };
}

export type ReaderOptions = { chainId: number; urls: readonly string[]; requestsPerSecond?: number };

/** A client for reading. Contract reads made at the same moment travel in one Multicall3 call. */
export function createReader({ chainId, urls, requestsPerSecond = PUBLIC_RPC_PACE }: ReaderOptions): PublicClient {
  if (urls.length === 0) throw new Error("at least one RPC URL is needed");
  return createPublicClient({
    batch: { multicall: true },
    cacheTime: 0, // a remembered block number would hide new blocks from the workers
    ccipRead: false, // or any contract could name a URL, and this server would open it
    chain: chainById(chainId),
    transport: fallback(
      urls.map((url) => pacedHttp(url, requestsPerSecond)),
      { retryCount: 4, retryDelay: 300 },
    ),
  });
}
