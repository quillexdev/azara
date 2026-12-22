// Every endpoint of docs/07: what it answers, what it refuses, and to whom. In production the
// suite has no wallets, and looks only at what is there.
import { z } from "zod";
import type { Outcome, Run } from "../../command.ts";
import { operatorsOf, peerAccess, testWallets } from "../../context.ts";
import { runScenarios } from "../runner.ts";
import { openSite, withWorld, worldVariables } from "../world.ts";
import { READS } from "./reads.ts";
import { shareSite } from "./shared.ts";
import type { ApiWorld } from "./shared.ts";
import { WRITES_AND_LIMITS } from "./writes.ts";

const variables = {
  ...worldVariables, ...peerAccess,
  APP_COMMIT: z.string().min(7),
  TEST_MNEMONIC: testWallets.TEST_MNEMONIC.optional(),
};

export const apiSuite = {
  variables,
  run: async (run: Run<z.infer<z.ZodObject<typeof variables>>>): Promise<Outcome> => {
    const { env, log, signal } = run;
    const { TEST_MNEMONIC } = env;
    const settings = { peerSecret: env.INTERNAL_HMAC_SECRET, webUrl: env.WEB_URL, commit: env.APP_COMMIT, operators: operatorsOf(env) };
    const play = (world: ApiWorld) => runScenarios([...READS, ...WRITES_AND_LIMITS], { world, appEnv: env.APP_ENV, log, signal });
    if (TEST_MNEMONIC === undefined) return await play(shareSite(await openSite(run), settings, null));
    return await withWorld({ ...run, env: { ...env, TEST_MNEMONIC } }, (world) => play(shareSite(world, settings, world)));
  },
};
