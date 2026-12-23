// A Treasury on a private chain, as `create-wallets.mjs` leaves it: with money, and
// without a single transaction.
import type { AppEnv, ChainConfig } from "@azara/chain/config";
import type { TestChain } from "@azara/chain/testing/anvil";
import type { Database } from "@azara/db";
import type { Address } from "@azara/protocol";
import { createLogger } from "@azara/shared";
import type { PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { lowercase } from "../context.ts";
import type { Operators } from "../context.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import type { DeployContext } from "../contracts/deploy.ts";
import { planContracts } from "../contracts/plan.ts";
import { withTreasury } from "../treasury.ts";

export const ETHER = 10n ** 18n;
export const COMMIT = "0123456789abcdef0123456789abcdef01234567";

/** Says nothing. */
export const log = createLogger("ops", "test", "0000000");
log.level = "silent";

export const newAccount = () => privateKeyToAccount(generatePrivateKey());
export const newAddress = (): Address => lowercase(newAccount().address);

export type SetupOptions = {
  appEnv?: AppEnv;
  balance?: bigint;
  operators?: (treasury: Address) => Operators;
  wallets?: Address[];
  config?: Partial<ChainConfig>;
};

export type TestTreasury = Awaited<ReturnType<typeof setUpTreasury>>;

export async function setUpTreasury(
  { chain, database, builds }: { chain: TestChain; database: Database; builds: ContractBuilds },
  options: SetupOptions = {},
) {
  const { appEnv = "rehearsal", balance = 100n * ETHER, wallets = [] } = options;
  const account = newAccount();
  const address = lowercase(account.address);
  await chain.client.setBalance({ address, value: balance });
  const plan = planContracts(appEnv, address);
  const operators = options.operators?.(address) ?? { publisher: newAddress(), attester: newAddress() };
  const minter = appEnv === "production" ? null : newAddress();
  const config: ChainConfig = {
    appEnv, chainId: 46_630, factory: plan[0].address, olderFactories: [], assets: [], allowedPeriods: [60n], safeMode: { kind: "age", seconds: 0n },
    explorerUrl: null, explorerApiUrl: null, requestsPerSecond: 1_000, maxTransfers: 500_000, maxRecipients: 100_000, ...options.config,
  };
  return {
    account, address, plan, operators, minter, config,
    /** What a new process does with the Treasury. Its RPC can misbehave to act out a crash. */
    open: <T>(use: (context: DeployContext) => Promise<T>, change: { client?: PublicClient; database?: Database } = {}): Promise<T> => {
      const { client = chain.reader, database: opened = database } = change;
      const { signal } = new AbortController();
      return withTreasury({ account, operators, wallets, config, client, database: opened, maxFee: ETHER, log, signal }, (treasury) =>
        use({ config, client, db: opened.db, commit: COMMIT, builds, operators, minter, treasury }),
      );
    },
    transactions: () => chain.client.getTransactionCount({ address }),
  };
}

/** The same RPC, with some of its answers replaced. */
export const lying = (client: PublicClient, answers: Partial<PublicClient>): PublicClient => ({ ...client, ...answers });
