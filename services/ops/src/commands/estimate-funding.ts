import { defineCommand } from "../command.ts";
import { lowercase, minterOf, openChain, operatorsOf, testWallets, treasuryAccess } from "../context.ts";
import { loadBuilds } from "../contracts/build.ts";
import { estimateFunding } from "../funding.ts";

export default defineCommand({
  name: "estimate-funding",
  variables: { ...treasuryAccess, TEST_MNEMONIC: testWallets.TEST_MNEMONIC.optional() },
  run: async ({ env, log, signal }) => {
    const estimate = await estimateFunding({
      ...(await openChain(env, { log, signal })),
      builds: loadBuilds(),
      operators: operatorsOf(env),
      minter: minterOf(env),
      treasury: lowercase(env.DEPLOYER_PRIVATE_KEY.address),
    });
    return { passed: true, summary: estimate };
  },
});
