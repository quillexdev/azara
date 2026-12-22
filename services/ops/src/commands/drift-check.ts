import { opsVariables, openOps } from "../autopilot/context.ts";
import { defineCommand } from "../command.ts";
import { createDriftCheck } from "../jobs/drift-check.ts";
import { runOnce } from "../jobs/runs.ts";

export default defineCommand({
  name: "drift-check",
  variables: opsVariables,
  run: async (run) => runOnce(createDriftCheck(await openOps(run)), run.signal),
});
