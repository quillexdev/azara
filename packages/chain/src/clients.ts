// Connections to the chain. Several URLs can back one client: when the first one
// fails, the next one answers.
import { setTimeout as sleep } from "node:timers/promises";
import { createPublicClient, fallback, http, TimeoutError } from "viem";
import type { Chain, PublicClient, Transport } from "viem";
import { robinhood, robinhoodTestnet } from "viem/chains";

const CHAINS: readonly Chain[] = [robinhood, robinhoodTestnet];
const TIMEOUT_MS = 20_000;
/** A server that let a request run out of time gets no others for this long, as long as another one can answer. */
const SILENT_MS = 60_000;
/**
 * For the receipts of a block, in bytes. Its 32,000,000 gas are enough for 84,000 of the smallest events, which
 * take about 31 MB. viem refuses every answer above 10 MiB, and nobody could read past such a block.
 */
const LONGEST_RECEIPTS = 40_000_000;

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

export type HttpOptions = {
  retryCount?: number;
  /** How long the server may take for one answer. */
  timeoutMs?: number;
  /** Another server is asked when this one fails. */
  hasReserve?: boolean;
};

/** An HTTP transport that never sends more than `perSecond` requests per second. */
export function pacedHttp(url: string, perSecond: number, { retryCount = 0, timeoutMs = TIMEOUT_MS, hasReserve = false }: HttpOptions = {}): Transport {
  const pace = createPacer(perSecond);
  const limits = { retryCount, timeout: timeoutMs };
  const [connect, connectForReceipts] = [http(url, limits), http(url, { ...limits, maxResponseBodySize: LONGEST_RECEIPTS })];
  // Without this, every request would wait for a server that hangs before it gets to the reserve. By then,
  // a public server has forgotten the state of the block that was asked for.
  let silence: { until: number; error: TimeoutError } | null = null;
  const failWhileSilent = () => {
    if (hasReserve && silence !== null && performance.now() < silence.until) throw silence.error;
  };
  return (options) => {
    const [transport, forReceipts] = [connect(options), connectForReceipts(options)];
    const request: typeof transport.request = async (...args) => {
      failWhileSilent();
      await pace();
      failWhileSilent(); // another request may have run out of time while this one waited for its turn
      const [{ method }] = args;
      try {
        return await (method === "eth_getBlockReceipts" ? forReceipts : transport).request(...args);
      } catch (error) {
        if (error instanceof TimeoutError) silence = { until: performance.now() + SILENT_MS, error };
        throw error;
      }
    };
    return { ...transport, request };
  };
}

/** Asks a server for its chain before anything else. One of another chain fails every request. */
function checkedFirst(connect: Transport, url: string, chainId: number): Transport {
  let check: Promise<void> | null = null;
  return (options) => {
    const transport = connect(options);
    const askChain = async () => {
      const id = Number(await transport.request({ method: "eth_chainId" }));
      if (id !== chainId) throw new Error(`the RPC at ${new URL(url).host} is on chain ${id}, not ${chainId}`);
    };
    const request: typeof transport.request = async (...args) => {
      check ??= askChain();
      try {
        await check;
      } catch (error) {
        check = null;
        throw error;
      }
      return await transport.request(...args);
    };
    return { ...transport, request };
  };
}

export type ReaderOptions = {
  chainId: number;
  urls: readonly string[];
  requestsPerSecond?: number;
  /** Those of the URLs that have not named their chain yet. They have to do so before their first answer counts. */
  unchecked?: readonly string[];
  timeoutMs?: number;
};

/** A client for reading. Contract reads made at the same moment travel in one Multicall3 call. */
export function createReader({ chainId, urls, requestsPerSecond = PUBLIC_RPC_PACE, unchecked = [], timeoutMs = TIMEOUT_MS }: ReaderOptions): PublicClient {
  if (urls.length === 0) throw new Error("at least one RPC URL is needed");
  const connect = (url: string, i: number) => {
    const server = pacedHttp(url, requestsPerSecond, { timeoutMs, hasReserve: i < urls.length - 1 });
    return unchecked.includes(url) ? checkedFirst(server, url, chainId) : server;
  };
  return createPublicClient({
    batch: { multicall: true },
    cacheTime: 0, // a remembered block number would hide new blocks from the workers
    ccipRead: false, // or any contract could name a URL, and this server would open it
    chain: chainById(chainId),
    transport: fallback(urls.map(connect), { retryCount: 4, retryDelay: 300 }),
  });
}
