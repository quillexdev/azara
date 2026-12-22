// Gives the Treasury of the rehearsal exactly what /launch asks the owner for. On the
// private chain that costs nothing, and it shows whether the amount is enough.
import { z } from "zod";
import { defineCommand } from "../command.ts";
import { lowercase, minterOf, openChain, operatorsOf, testWallets, treasuryAccess } from "../context.ts";
import { loadBuilds } from "../contracts/build.ts";
import { estimateFunding } from "../funding.ts";
import { openRehearsalChain } from "../rehearsal-chain.ts";

export default defineCommand({
  name: "rehearsal-fund",
  variables: { ...treasuryAccess, ...testWallets, CHAIN_ADMIN_SECRET: z.string().min(32) },
  environments: ["rehearsal"],
  run: async ({ env, log, signal }) => {
    const { address, balance, required } = await estimateFunding({
      ...(await openChain(env, { log, signal })),
      builds: loadBuilds(),
      operators: operatorsOf(env),
      minter: minterOf(env),
      treasury: lowercase(env.DEPLOYER_PRIVATE_KEY.address),
    });
    await openRehearsalChain(env.RPC_URLS_A[0] ?? "", env.CHAIN_ADMIN_SECRET).client.setBalance({ address, value: balance + required });
    return { passed: true, summary: { address, before: balance, after: balance + required } };
  },
});
