// What the suites work with: the chain, the API, and wallets that act as issuers and recipients.
// Nothing here is a fake. In the rehearsal and in staging the same code runs, only the clocks differ.
import type { ChainConfig } from "@azara/chain/config";
import type { Database } from "@azara/db";
import { distributors } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import { factoryAbi } from "@azara/protocol/abi";
import type { Logger } from "@azara/shared";
import { inArray } from "drizzle-orm";
import type { PublicClient } from "viem";
import type { z } from "zod";
import type { Run } from "../command.ts";
import { chainAccess, openChain, operatorsOf, siteAccess, testWallets, treasuryAccess } from "../context.ts";
import type { Operators } from "../context.ts";
import { loadBuilds } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { hideDistributors } from "../hidden.ts";
import { createApi } from "./api.ts";
import type { Api } from "./api.ts";
import { present } from "./check.ts";
import { fundWallets } from "./funds.ts";
import { Wallet } from "./wallets.ts";
import type { Link } from "./wallets.ts";
import { Watch } from "./watch.ts";

export const siteVariables = { ...chainAccess, ...siteAccess };
export const worldVariables = { ...siteVariables, ...treasuryAccess, ...testWallets };

export type SiteRun = Run<z.infer<z.ZodObject<typeof siteVariables>>>;
export type WorldRun = Run<z.infer<z.ZodObject<typeof worldVariables>>>;

/** Everything that can be looked at without a wallet. */
export type Site = {
  config: ChainConfig;
  client: PublicClient;
  api: Api;
  database: Database;
  log: Logger;
  signal: AbortSignal;
};

type Pace = {
  /** The pause between two looks at the chain, at the API and for a receipt. */
  chainMs: number;
  apiMs: number;
  receiptMs: number;
  /** How long something may take that depends on the clocks of the system. */
  patienceSeconds: number;
  /** What a new distributor needs until it exists and has money. */
  headStart: bigint;
  /** After so long without any reaction there won't be one. More than two rounds of every service. */
  quiet: bigint;
  /** How long before the end of a period a transaction leaves, to be in one of its last blocks. */
  lastMoment: bigint;
};

/** The safe block of the public network is 10 to 25 minutes old, and its services look only every 30 seconds. */
const PACES: Record<ChainConfig["appEnv"], Pace> = {
  rehearsal: { chainMs: 1_000, apiMs: 2_000, receiptMs: 250, patienceSeconds: 300, headStart: 20n, quiet: 15n, lastMoment: 3n },
  staging: { chainMs: 5_000, apiMs: 10_000, receiptMs: 1_000, patienceSeconds: 4_500, headStart: 90n, quiet: 120n, lastMoment: 10n },
  production: { chainMs: 5_000, apiMs: 10_000, receiptMs: 1_000, patienceSeconds: 4_500, headStart: 90n, quiet: 120n, lastMoment: 10n },
};

export type World = Site & {
  pace: Pace;
  operators: Operators;
  builds: ContractBuilds;
  watch: Watch;
  link: Link;
  /** All of them. The first one mints the test tokens. */
  wallets: readonly Wallet[];
  minter: Wallet;
  /** Takes turns, so that several distributors can be created at the same time. */
  nextIssuer: () => Wallet;
  /** The five accounts that share the fixed payouts. */
  recipients: readonly Wallet[];
  /** Pays for the claims of others. */
  stranger: Wallet;
  /** The shortest period that this environment allows. All times are in seconds. */
  period: bigint;
  limits: { roleDelay: bigint; staleAfter: bigint; minReviewPeriod: bigint; minClaimWindow: bigint };
  /** Every distributor that this run has created. */
  created: Set<Address>;
  /** Takes these out of the public directory of staging, which strangers look at. */
  hide: (addresses: readonly Address[]) => Promise<void>;
};

export async function openSite({ env, database, log, signal }: SiteRun): Promise<Site> {
  const { config, client } = await openChain(env, { log, signal });
  return { config, client, api: createApi({ url: env.PUBLIC_API_URL, pollMs: PACES[env.APP_ENV].apiMs, signal }), database, log, signal };
}

/** Opens everything, gives the wallets money for gas, and leaves no test distributor in the public directory. */
export async function withWorld<T>(run: WorldRun, use: (world: World) => Promise<T>): Promise<T> {
  const { env, log, signal, database } = run;
  const site = await openSite(run);
  const { config, client } = site;
  const pace = PACES[env.APP_ENV];
  const operators = operatorsOf(env);
  const link: Link = { chainId: config.chainId, client, signal, pollMs: pace.receiptMs, height: 0n };
  const wallets = env.TEST_MNEMONIC.map((account) => new Wallet(account, link));
  const at = (index: number) => present(wallets[index], `there is no test wallet ${index}`);
  const issuers = wallets.slice(1, 5);
  await fundWallets(
    { account: env.DEPLOYER_PRIVATE_KEY, operators, config, client, database, maxFee: env.MAX_TX_FEE_WEI, log, signal }, wallets, 1 + issuers.length,
  );

  const limitOf = (functionName: keyof World["limits"]) => client.readContract({ abi: factoryAbi, address: config.factory, functionName });
  const [roleDelay, staleAfter, minReviewPeriod, minClaimWindow] = await Promise.all([
    limitOf("roleDelay"), limitOf("staleAfter"), limitOf("minReviewPeriod"), limitOf("minClaimWindow"),
  ]);
  let turn = 0;
  const created = new Set<Address>();
  const world: World = {
    ...site, pace, operators, link, wallets, created,
    builds: loadBuilds(),
    watch: new Watch({ link, everyMs: pace.chainMs, patienceSeconds: pace.patienceSeconds, log }),
    minter: at(0),
    nextIssuer: () => present(issuers[turn++ % issuers.length], "there are no issuers"),
    recipients: wallets.slice(5, 10),
    stranger: at(10),
    period: present(config.allowedPeriods[0], "no period is allowed"),
    limits: { roleDelay, staleAfter, minReviewPeriod, minClaimWindow },
    hide: async (addresses) => {
      if (config.appEnv === "staging") await hideDistributors(database.db, addresses);
    },
  };
  try {
    return await use(world);
  } finally {
    // Those of a run that was killed are still in the directory, so look for all of them.
    if (config.appEnv === "staging") {
      const owners = wallets.map(({ address }) => address);
      const known = await database.db.select({ address: distributors.address }).from(distributors).where(inArray(distributors.owner, owners));
      await hideDistributors(database.db, [...created, ...known.map(({ address }) => address)]);
    }
  }
}
