import { createReader } from "@azara/chain/clients";
import type { ChainConfig } from "@azara/chain/config";
import type { PublicClient } from "viem";
import type { Logger } from "./log.ts";
import { pause } from "./repeat.ts";
import type { Service } from "./service.ts";

const CHECK_EVERY_MS = 60_000;
const RECONNECT_AFTER_MS = 5_000;
/** How long the start waits for the other RPCs once one of them has answered. */
const OTHERS_MS = 3_000;

/**
 * Connects to the RPCs once at least one of them answers. An RPC of another chain is a mistake in the
 * settings, and no waiting would repair it. One that gives no answer now may still be such a mistake, so
 * it has to name its chain before it is used.
 */
export async function connect(
  options: { chainId: number; urls: readonly string[]; requestsPerSecond: number },
  { log, signal }: { log: Logger; signal: AbortSignal },
): Promise<PublicClient> {
  const { chainId, urls, requestsPerSecond } = options;
  for (;;) {
    signal.throwIfAborted();
    const ids = new Map<string, number>();
    const answers = urls.map(async (url) => {
      try {
        ids.set(url, await createReader({ chainId, urls: [url], requestsPerSecond }).getChainId());
      } catch (error) {
        log.warn({ err: error, rpc: new URL(url).host }, "an RPC gave no answer");
        throw error;
      }
    });
    await Promise.race([Promise.allSettled(answers), Promise.any(answers).then(() => pause(OTHERS_MS, signal), () => undefined)]);
    for (const [url, id] of ids) {
      if (id !== chainId) throw new Error(`the RPC at ${new URL(url).host} is on chain ${id}, not ${chainId}`);
    }
    if (ids.size > 0) return createReader({ ...options, unchecked: urls.filter((url) => !ids.has(url)) });
    await pause(RECONNECT_AFTER_MS, signal);
  }
}

/**
 * Waits until the factory has code, and answers true. Its address is known before it is deployed,
 * so a service can start early and needs no restart later. See docs/02 section 3. Distributors of
 * an older factory can't wait for its successor, so with one of those the answer comes at once. It
 * is false while the newest factory is missing.
 */
export async function waitForFactory(
  service: Pick<Service<unknown>, "log" | "report" | "signal">,
  client: PublicClient,
  { factory, olderFactories }: Pick<ChainConfig, "factory" | "olderFactories">,
  onMissing?: () => Promise<void>,
): Promise<boolean> {
  for (let isFirst = true; ; isFirst = false) {
    service.signal.throwIfAborted();
    try {
      const isThere = (await client.getCode({ address: factory })) !== undefined;
      const hasWork = isThere || olderFactories.length > 0;
      if (!isThere && isFirst) service.log.info({ factory }, hasWork ? "the newest contracts are missing" : "waiting for the contracts");
      service.report({ state: hasWork ? "working" : "awaiting_contracts" });
      if (!isThere) await onMissing?.();
      if (hasWork) return isThere;
    } catch (error) {
      service.log.warn({ err: error }, "could not look for the contracts");
    }
    await pause(CHECK_EVERY_MS, service.signal);
  }
}
