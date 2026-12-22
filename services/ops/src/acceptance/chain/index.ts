// The scenarios of docs/12 section 2. Each one has its own distributor, so all of them run at the
// same time and the suite takes only as long as the slowest.
import type { Outcome } from "../../command.ts";
import { runScenarios, TEST_NETWORKS } from "../runner.ts";
import { withWorld, worldVariables } from "../world.ts";
import type { WorldRun } from "../world.ts";
import { CHANGES } from "./changes.ts";
import { EPOCHS } from "./epochs.ts";
import { HOLDERS } from "./holders.ts";
import { shareWorld } from "./shared.ts";

const SCENARIOS = [...EPOCHS, ...HOLDERS, ...CHANGES].sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));

export const chainSuite = {
  environments: TEST_NETWORKS,
  variables: worldVariables,
  run: (run: WorldRun): Promise<Outcome> =>
    withWorld(run, (world) => runScenarios(SCENARIOS, { world: shareWorld(world), appEnv: run.env.APP_ENV, log: run.log, signal: run.signal })),
};
