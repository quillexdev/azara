// What the server knows about the running system, asked once per page.
import "server-only";
import { headers } from "next/headers";
import { cache } from "react";
import { api } from "./api.ts";
import { settings } from "./config.ts";
import { CANNOT_LOAD, CONTRACTS_NOT_LIVE, SETTINGS_MISMATCH } from "./errors.ts";
import { CLOSED_HEADER } from "./gate.ts";
import type { SiteState } from "./use-site.ts";

/** Open pages refresh until the contracts exist, so this may not be old. See docs/08 section 2. */
const CONFIG_SECONDS = 10;
/** Every page waits for this answer, and shows its texts rather than wait much longer. */
const PATIENCE_MS = 2_500;

export const getSite = cache(async (): Promise<SiteState & { isMismatched: boolean }> => {
  try {
    const config = await api.config({ revalidate: CONFIG_SECONDS, signal: AbortSignal.timeout(PATIENCE_MS) });
    // The build and the server have to name the same contracts, or funds could go to a wrong address.
    const isMismatched = config.factory !== settings.factory || config.chainId !== settings.chainId;
    const reason = isMismatched ? SETTINGS_MISMATCH : config.contractsReady ? null : CONTRACTS_NOT_LIVE;
    return { config, isMismatched, transactionsOff: reason };
  } catch (error) {
    console.error("the configuration could not be loaded:", error);
    return { config: null, isMismatched: false, transactionsOff: CANNOT_LOAD };
  }
});

/** True while production waits for its opening. The proxy decides, see proxy.ts. */
export async function isClosed(): Promise<boolean> {
  return (await headers()).has(CLOSED_HEADER);
}
