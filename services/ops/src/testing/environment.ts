// The variables of an environment, as scripts/set-environment.mjs sets them. Only the clock of the
// safe block and the pace are other ones.
import { readChainConfig } from "@azara/chain/config";
import type { AppEnv } from "@azara/chain/config";
import type { Database } from "@azara/db";
import type { Address } from "@azara/protocol";
import type { PublicClient } from "viem";
import { z } from "zod";
import { createOps, opsVariables } from "../autopilot/context.ts";
import type { Ops } from "../autopilot/context.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { createWallets } from "../wallets.ts";
import type { Variable, Wallets } from "../wallets.ts";
import { COMMIT, log } from "./setup.ts";

export type Env = Record<string, string>;

/** Staging and production both know it. */
export const SECRET = "a secret that both environments share, 32";

/** What every service gets. */
export function sharedVariables({ environment, addresses }: Wallets): Env {
  const { AzaraFactory = "", RehearsalWETH = "", StagingUSD = "" } = addresses;
  const isProduction = environment === "production";
  const weth = environment === "rehearsal" ? `WETH:${RehearsalWETH}:18:Wrapped Ether` : "WETH";
  return {
    APP_ENV: environment, APP_COMMIT: COMMIT, CHAIN_ID: isProduction ? "4663" : "46630", FACTORY_ADDRESS: AzaraFactory,
    SUPPORTED_ASSETS: isProduction ? "ETH,WETH,USDG" : `ETH,${weth},StagingUSD:${StagingUSD}:6:Staging USD`,
    MAX_POOL: isProduction ? "ETH=2,WETH=2,USDG=5000" : "ETH=2,WETH=2,StagingUSD=5000",
    ALLOWED_PERIODS: { rehearsal: "60,600", staging: "600,86400,604800,2592000", production: "86400,604800,2592000" }[environment],
    SAFE_MODE: "age", SAFE_LAG_SECONDS: "1", RPC_REQUESTS_PER_SECOND: "500", EXPLORER_URL: "", EXPLORER_API_URL: "",
  };
}

/** What only this service may know. */
export const secretsOf = ({ secrets }: Wallets, service: Variable["service"]): Env =>
  Object.fromEntries(secrets.filter((secret) => secret.service === service).map(({ name, value }) => [name, value]));

/** Where everything is that `ops` talks to. */
export type Doors = { rpcA: string; rpcB: string; api: string; web: string; peer?: string };

export function opsVariablesOf(wallets: Wallets, { rpcA, rpcB, api, web, peer = "" }: Doors): Env {
  const { Publisher, Attester } = wallets.addresses;
  return {
    ...sharedVariables(wallets), ...secretsOf(wallets, "ops"), RPC_URLS_A: rpcA, RPC_URLS_B: rpcB, PUBLIC_API_URL: api, WEB_URL: web, PEER_API_URL: peer,
    PUBLISHER_ADDRESS: Publisher, ATTESTER_ADDRESS: Attester, SITE_PREVIEW_SECRET: SECRET, INTERNAL_HMAC_SECRET: SECRET,
  };
}

export type TestOps = Ops & { wallets: Ops["wallets"]; alarms: { code: string; message: string }[] };

/** The same as in a process of `ops`, without a process. Nobody answers at a door that is not given. */
export function openTestOps({ appEnv, client, database, builds, doors = {}, wallets = createWallets(appEnv), olderFactories = [] }: {
  appEnv: AppEnv; client: PublicClient; database: Database; builds: ContractBuilds; doors?: Partial<Doors>; wallets?: Wallets; olderFactories?: Address[];
}): TestOps {
  const nobody = "http://127.0.0.1:9";
  const variables = {
    ...opsVariablesOf(wallets, { rpcA: nobody, rpcB: "", api: nobody, web: nobody, ...doors }), OLDER_FACTORIES: olderFactories.join(","),
  };
  const env = z.object(opsVariables).parse(variables);
  const alarms: TestOps["alarms"] = [];
  const alert: Ops["alert"] = (code, message) => {
    alarms.push({ code, message });
  };
  return { ...createOps(env, { database, log, alert }, { config: readChainConfig(env), client, builds }), alarms };
}
