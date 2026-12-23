import { createReader } from "@azara/chain/clients";
import type { ChainConfig } from "@azara/chain/config";
import type { PublicClient } from "viem";
import type { Logger } from "./log.ts";
import { pause } from "./repeat.ts";
import type { Service } from "./service.ts";

const CHECK_EVERY_MS = 60_000;
const RECONNECT_AFTER_MS = 5_000;

/**
 * Connects to the RPCs that answer, once at least one does. An RPC of another chain is a
 * mistake in the settings, and no waiting would repair it.
 */
export async function connect(
  options: { chainId: number; urls: readonly string[]; requestsPerSecond: number },
  { log, signal }: { log: Logger; signal: AbortSignal },
): Promise<PublicClient> {
  const { chainId, urls, requestsPerSecond } = options;
  for (;;) {
    signal.throwIfAborted();
    const ids = await Promise.all(
      urls.map((url) =>
        createReader({ chainId, urls: [url], requestsPerSecond }).getChainId().catch((error: unknown) => {
          log.warn({ err: error, rpc: new URL(url).host }, "an RPC gave no answer");
          return null;
        }),
      ),
    );
    ids.forEach((id, i) => {
      if (id !== null && id !== chainId) {
        throw new Error(`the RPC at ${new URL(urls[i] ?? "").host} is on chain ${id}, not ${chainId}`);
      }
    });
    if (ids.some((id) => id !== null)) return createReader(options);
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
