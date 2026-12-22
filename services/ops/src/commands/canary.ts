// Practises the first payout of production. The real one is step M5 of the autopilot.
import { payFirstEpoch } from "../autopilot/canary.ts";
import { opsVariables, openOps } from "../autopilot/context.ts";
import { paceOf } from "../autopilot/pace.ts";
import { TOOLS } from "../autopilot/tools.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "canary",
  variables: opsVariables,
  environments: ["rehearsal", "staging"],
  run: async (run) => {
    const { env, log, signal } = run;
    const note = (message: string, transactions: readonly string[]) => {
      log.info({ transactions }, message);
      return Promise.resolve();
    };
    const result = await payFirstEpoch(await openOps(run), { tools: TOOLS, pace: paceOf(env.APP_ENV, null), note, signal });
    return { passed: true, summary: result };
  },
});
