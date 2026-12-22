// Checks everything that mainnet requires, once and now. The autopilot does the same on its own.
import { opsVariables, openOps } from "../autopilot/context.ts";
import { checkGate } from "../autopilot/gate.ts";
import { TOOLS } from "../autopilot/tools.ts";
import { defineCommand } from "../command.ts";

export default defineCommand({
  name: "gate-mainnet",
  variables: opsVariables,
  run: async (run) => {
    const { passed, items } = await checkGate(await openOps(run), TOOLS, run.signal);
    return { passed, summary: { items } };
  },
});
