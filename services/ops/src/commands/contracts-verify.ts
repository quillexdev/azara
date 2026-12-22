// Checks the factory on chain, then publishes the source of everything the Treasury created.
import { Explorer } from "@azara/chain/explorer";
import { Sourcify } from "@azara/chain/sourcify";
import { defineCommand } from "../command.ts";
import { lowercase, minterOf, openChain, operatorsOf, testWallets, treasuryAccess } from "../context.ts";
import { loadBuilds } from "../contracts/build.ts";
import { checkFactory } from "../contracts/check.ts";
import { planContracts } from "../contracts/plan.ts";
import { verifySource } from "../contracts/verify.ts";
import type { SourceResult } from "../contracts/verify.ts";

export default defineCommand({
  name: "contracts-verify",
  // Production has no test wallets, and no token that they could mint.
  variables: { ...treasuryAccess, TEST_MNEMONIC: testWallets.TEST_MNEMONIC.optional() },
  run: async ({ env, log, signal }) => {
    const { config, client } = await openChain(env, { log, signal });
    const builds = loadBuilds();
    const operators = operatorsOf(env);
    const treasury = lowercase(env.DEPLOYER_PRIVATE_KEY.address);
    const checks = await checkFactory({ config, client, builds, operators, treasury });
    const isAsBuilt = checks.every(({ passed }) => passed);
    if (!isAsBuilt || config.explorerApiUrl === null) {
      const sources = isAsBuilt ? "this environment has no explorer" : "not published, because the factory differs from the build";
      return { passed: isAsBuilt, summary: { checks, sources } };
    }
    const context = {
      appEnv: config.appEnv, builds, operators, signal,
      minter: minterOf(env),
      explorer: new Explorer(config.explorerApiUrl),
      sourcify: new Sourcify(config.chainId),
    };
    const sources: SourceResult[] = [];
    for (const contract of planContracts(config.appEnv, treasury)) sources.push(await verifySource(context, contract));
    return { passed: sources.every(({ verifiedBy }) => verifiedBy !== null), summary: { checks, sources } };
  },
});
