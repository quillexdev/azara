import { TEST_SETTINGS } from "@/test/settings.ts";
import { afterEach, describe, expect, test, vi } from "vitest";

/** The name depends on the build, so each one loads the files anew. */
async function load(env: string, chainId: string) {
  vi.resetModules();
  for (const [name, value] of Object.entries({ ...TEST_SETTINGS, NEXT_PUBLIC_APP_ENV: env, NEXT_PUBLIC_CHAIN_ID: chainId })) vi.stubEnv(name, value);
  const [{ NETWORK }, { WALLET_TEXT }, { chain }] = await Promise.all([import("./network.ts"), import("./errors.ts"), import("./chain.ts")]);
  return { NETWORK, text: WALLET_TEXT.wrongNetwork, inTheWallet: chain.name };
}

describe("the name of the network", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test.each([
    ["rehearsal", "46630", "Robinhood Chain Testnet"],
    ["staging", "46630", "Robinhood Chain Testnet"],
    ["production", "4663", "Robinhood Chain"],
  ])("is the one that a wallet shows, in %s", async (env, chainId, name) => {
    expect(await load(env, chainId)).toEqual({ NETWORK: name, text: `Switch to ${name} to continue.`, inTheWallet: name });
  });
});
