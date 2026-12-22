// The settings and connections that commands share. Each command lists the variables that
// it needs, so it never fails for one that belongs to something else. See docs/11 section 7.
import { chainVariables, lowercaseAddress, optionalUrl, privateKey, readChainConfig, urlList, weiAmount } from "@azara/chain/config";
import type { AppEnv, ChainConfig } from "@azara/chain/config";
import type { Address } from "@azara/protocol";
import { connect } from "@azara/shared";
import type { Logger } from "@azara/shared";
import type { PublicClient } from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import type { HDAccount } from "viem/accounts";
import { z } from "zod";

const TEST_WALLETS = 25;
const CANARY_WALLETS = 3;
const CONNECT_WITHIN_MS = 60_000;

/** Turns a phrase into its wallets at once, so that no other code ever holds the phrase. */
const walletsOf = (count: number) =>
  z.string().transform((phrase, context): HDAccount[] => {
    try {
      return Array.from({ length: count }, (_, addressIndex) => mnemonicToAccount(phrase, { addressIndex }));
    } catch {
      context.addIssue({ code: "custom", message: "must be a mnemonic phrase" });
      return z.NEVER;
    }
  });

const account = privateKey.transform((key, context) => {
  try {
    return privateKeyToAccount(key);
  } catch {
    context.addIssue({ code: "custom", message: "must be a key that exists" });
    return z.NEVER;
  }
});

const sharedSecret = z.string().min(32);
const withoutSlash = (url: string) => url.replace(/\/+$/, "");
const baseUrl = z.url().transform(withoutSlash);

export const chainAccess = { ...chainVariables, RPC_URLS_A: urlList };

/** The private chain with its test functions, which only the rehearsal has. */
export const rehearsalAccess = { ...chainAccess, CHAIN_ADMIN_SECRET: sharedSecret };

/** The API and the website of this environment. The secret opens the site while it is still closed. */
export const siteAccess = { PUBLIC_API_URL: baseUrl, WEB_URL: baseUrl, SITE_PREVIEW_SECRET: sharedSecret };

/** The API of the other public network, and what signs a request to it. In the rehearsal the URL is null. */
export const peerAccess = {
  PEER_API_URL: optionalUrl.transform((url) => (url === null ? null : withoutSlash(url))),
  INTERNAL_HMAC_SECRET: sharedSecret,
};

/** Only the addresses of the operators. Their keys never leave their own services. */
export const operatorAddresses = { PUBLISHER_ADDRESS: lowercaseAddress, ATTESTER_ADDRESS: lowercaseAddress };

export const treasuryAccess = {
  ...chainAccess,
  ...operatorAddresses,
  DEPLOYER_PRIVATE_KEY: account,
  MAX_TX_FEE_WEI: weiAmount.default(50_000_000_000_000_000n),
};

/** Rehearsal and staging have these. The first wallet is the one that mints the test tokens. */
export const testWallets = { TEST_MNEMONIC: walletsOf(TEST_WALLETS) };

/** Production has these instead. */
export const canaryWallets = { CANARY_MNEMONIC: walletsOf(CANARY_WALLETS) };

export type Operators = { publisher: Address; attester: Address };

export function operatorsOf(env: { PUBLISHER_ADDRESS: Address; ATTESTER_ADDRESS: Address }): Operators {
  return { publisher: env.PUBLISHER_ADDRESS, attester: env.ATTESTER_ADDRESS };
}

export const lowercase = (address: string): Address => address.toLowerCase() as Address;

/** Who may mint the test tokens. Production has none, so there it is nobody. */
export function minterOf({ APP_ENV, TEST_MNEMONIC }: { APP_ENV: AppEnv; TEST_MNEMONIC?: readonly HDAccount[] | undefined }): Address | null {
  if (APP_ENV === "production") return null;
  const minter = TEST_MNEMONIC?.[0];
  if (minter === undefined) throw new Error("Check the variables of this service. TEST_MNEMONIC is missing");
  return lowercase(minter.address);
}

/** Checks the settings of the chain and connects to it. Fails when no RPC answers within a minute. */
export async function openChain(
  env: Parameters<typeof readChainConfig>[0] & { RPC_URLS_A: string[] },
  { log, signal }: { log: Logger; signal: AbortSignal },
): Promise<{ config: ChainConfig; client: PublicClient }> {
  const config = readChainConfig(env);
  const limit = AbortSignal.any([signal, AbortSignal.timeout(CONNECT_WITHIN_MS)]);
  return { config, client: await connect({ ...config, urls: env.RPC_URLS_A }, { log, signal: limit }) };
}
