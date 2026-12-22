import { opsVariables, openOps } from "../autopilot/context.ts";
import { defineCommand } from "../command.ts";
import { createRecomputeAudit } from "../jobs/recompute-audit.ts";
import { runOnce } from "../jobs/runs.ts";

export default defineCommand({
  name: "recompute-audit",
  variables: opsVariables,
  run: async (run) => runOnce(createRecomputeAudit(await openOps(run)), run.signal),
});
