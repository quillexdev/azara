// Deploys the factory and the test tokens in one go. Mainnet has no such shortcut: there
// only the autopilot deploys, after its gate.
import { defineCommand } from "../command.ts";
import { minterOf, openChain, operatorsOf, testWallets, treasuryAccess } from "../context.ts";
import { storeArtifacts } from "../contracts/artifacts.ts";
import { loadBuilds } from "../contracts/build.ts";
import { checkFactory } from "../contracts/check.ts";
import { deployFactory, deployTestAssets } from "../contracts/deploy.ts";
import type { DeployContext } from "../contracts/deploy.ts";
import { withTreasury } from "../treasury.ts";

export default defineCommand({
  name: "contracts-deploy",
  variables: { ...treasuryAccess, ...testWallets },
  environments: ["rehearsal", "staging"],
  run: async ({ env, database, log, signal }) => {
    const { config, client } = await openChain(env, { log, signal });
    const builds = loadBuilds();
    const operators = operatorsOf(env);
    const options = { account: env.DEPLOYER_PRIVATE_KEY, operators, config, client, database, maxFee: env.MAX_TX_FEE_WEI, log, signal };
    return await withTreasury(options, async (treasury) => {
      const context: DeployContext = {
        config, client, db: database.db, commit: env.APP_COMMIT, builds, operators, treasury, minter: minterOf(env),
      };
      const factory = await deployFactory(context);
      const checks = await checkFactory({ ...context, treasury: treasury.address });
      if (checks.some(({ passed }) => !passed)) return { passed: false, summary: { factory, checks } };
      await storeArtifacts(database.db, builds, env.APP_COMMIT);
      const testAssets = await deployTestAssets(context);
      const summary = { factory, checks, testAssets };
      // Running twice is a mistake that somebody should notice, even though it changed nothing.
      if (![factory, ...testAssets].some(({ isNew }) => isNew)) {
        return { passed: false, summary: { ...summary, error: "every contract was deployed before, so nothing was sent" } };
      }
      return { passed: true, summary };
    });
  },
});
