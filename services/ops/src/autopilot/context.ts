// What the steps, the gate and the regular jobs work with. The autopilot builds it once, and a
// command that runs one of them on its own builds the same.
import type { ChainConfig } from "@azara/chain/config";
import type { Database, Db } from "@azara/db";
import type { Address } from "@azara/protocol";
import type { Logger, Service } from "@azara/shared";
import type { PublicClient } from "viem";
import type { HDAccount } from "viem/accounts";
import { z } from "zod";
import type { Run } from "../command.ts";
import {
  canaryWallets, lowercase, minterOf, openChain, operatorsOf, peerAccess, siteAccess, testWallets, treasuryAccess,
} from "../context.ts";
import type { Operators } from "../context.ts";
import { loadBuilds } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import type { DeployContext } from "../contracts/deploy.ts";
import { withTreasury } from "../treasury.ts";

/** What the attester reads the chain through. The list is empty while there is only one RPC. */
const secondRpc = z
  .string()
  .default("")
  .transform((list) => list.split(",").map((url) => url.trim()).filter((url) => url !== ""))
  .pipe(z.array(z.url()));

export const opsVariables = {
  ...treasuryAccess, ...siteAccess, ...peerAccess,
  APP_COMMIT: z.string().min(7),
  RPC_URLS_B: secondRpc,
  TEST_MNEMONIC: testWallets.TEST_MNEMONIC.optional(),
  CANARY_MNEMONIC: canaryWallets.CANARY_MNEMONIC.optional(),
};

export type OpsEnv = z.infer<z.ZodObject<typeof opsVariables>>;

export type Ops = {
  env: OpsEnv;
  commit: string;
  config: ChainConfig;
  client: PublicClient;
  database: Database;
  db: Db;
  log: Logger;
  alert: Service<unknown>["alert"];
  builds: ContractBuilds;
  operators: Operators;
  /** Who may mint the test tokens. Production has none. */
  minter: Address | null;
  /** The address of the Treasury. */
  treasury: Address;
  /** The canary wallets in production, and the test wallets everywhere else. */
  wallets: readonly HDAccount[];
  /** Opens the Treasury for `use`. */
  withTreasury: <T>(signal: AbortSignal, use: (context: DeployContext) => Promise<T>) => Promise<T>;
};

export function createOps(
  env: OpsEnv,
  { database, log, alert }: Pick<Service<unknown>, "database" | "log" | "alert">,
  { config, client, builds }: Pick<Ops, "config" | "client" | "builds">,
): Ops {
  const { APP_COMMIT: commit, DEPLOYER_PRIVATE_KEY: account, MAX_TX_FEE_WEI: maxFee } = env;
  const { db } = database;
  const operators = operatorsOf(env);
  const minter = minterOf(env);
  const wallets = config.appEnv === "production" ? env.CANARY_MNEMONIC : env.TEST_MNEMONIC;
  if (wallets === undefined) throw new Error("Check the variables of this service. CANARY_MNEMONIC is missing");
  const payees = wallets.map(({ address }) => lowercase(address));
  return {
    env, commit, config, client, database, db, log, alert, builds, operators, minter, wallets,
    treasury: lowercase(account.address),
    withTreasury: (signal, use) =>
      withTreasury({ account, operators, wallets: payees, config, client, database, maxFee, log, signal }, (treasury) =>
        use({ config, client, db, commit, builds, operators, minter, treasury }),
      ),
  };
}

/** For a command that does the work of the autopilot once. Its alarms only reach the log. */
export async function openOps({ env, database, log, signal }: Run<OpsEnv>): Promise<Ops> {
  const alert: Ops["alert"] = (code, message, context) => {
    log.error({ alert: code, ...context }, message);
  };
  return createOps(env, { database, log, alert }, { ...(await openChain(env, { log, signal })), builds: loadBuilds() });
}
