import { defineCommand } from "../command.ts";
import { openChain, operatorsOf, treasuryAccess } from "../context.ts";
import { distributeGas } from "../funding.ts";
import { withTreasury } from "../treasury.ts";

export default defineCommand({
  name: "distribute-gas",
  variables: treasuryAccess,
  run: async ({ env, database, log, signal }) => {
    const { config, client } = await openChain(env, { log, signal });
    const operators = operatorsOf(env);
    const options = { account: env.DEPLOYER_PRIVATE_KEY, operators, config, client, database, maxFee: env.MAX_TX_FEE_WEI, log, signal };
    const shares = await withTreasury(options, (treasury) => distributeGas({ client, operators, treasury }));
    return { passed: shares.every(({ missing }) => missing === 0n), summary: { shares } };
  },
});
