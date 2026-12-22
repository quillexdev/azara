// Gives the Treasury of the rehearsal exactly what /launch asks the owner for. On the
// private chain that costs nothing, and it shows whether the amount is enough.
import { readSetting } from "@azara/db";
import { defineCommand } from "../command.ts";
import { lowercase, minterOf, openChain, operatorsOf, rehearsalAccess, testWallets, treasuryAccess } from "../context.ts";
import { loadBuilds } from "../contracts/build.ts";
import { estimateFunding } from "../funding.ts";
import { openRehearsalChain } from "../rehearsal-chain.ts";

export default defineCommand({
  name: "rehearsal-fund",
  variables: { ...rehearsalAccess, ...treasuryAccess, ...testWallets },
  environments: ["rehearsal"],
  run: async ({ env, database: { db }, log, signal }) => {
    const { address, balance, required: current } = await estimateFunding({
      ...(await openChain(env, { log, signal })),
      builds: loadBuilds(),
      operators: operatorsOf(env),
      minter: minterOf(env),
      treasury: lowercase(env.DEPLOYER_PRIVATE_KEY.address),
    });
    // The price of gas moves all the time, and the autopilot follows it only once an hour.
    const asked = await readSetting(db, "funding");
    const required = asked?.address === address ? BigInt(asked.requiredWei) : current;
    await openRehearsalChain(env.RPC_URLS_A[0] ?? "", env.CHAIN_ADMIN_SECRET).client.setBalance({ address, value: balance + required });
    return { passed: true, summary: { address, before: balance, after: balance + required } };
  },
});
