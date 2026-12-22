// The faults of docs/12 section 3. Only the private chain of the rehearsal has the switches for
// them, and only there nobody is harmed when the database is lost.
import type { Outcome } from "../../command.ts";
import { shareWorld } from "../chain/shared.ts";
import { runScenarios, Skipped, stageOf } from "../runner.ts";
import { withWorld } from "../world.ts";
import { LARGE } from "./large.ts";
import { LIES } from "./lies.ts";
import { LOSSES } from "./losses.ts";
import { OUTAGES } from "./outages.ts";
import { faultVariables, openPrivateChain } from "./shared.ts";
import type { FaultRun, FaultScenario } from "./shared.ts";

/** It has to begin with nothing, and this suite needs contracts. */
const ELSEWHERE: FaultScenario = {
  id: "F10", title: "Kill the autopilot at every step of the launch", environments: ["rehearsal"],
  run: () => Promise.reject(new Skipped("this begins in an empty environment, so it is a suite of its own: acceptance launch")),
};

/** The database is lost when there is something to bring back, and before the largest epoch would make that slow. */
const SCENARIOS = [...LIES, ...OUTAGES, ...LOSSES, ELSEWHERE, ...LARGE];

export const faultSuite = {
  environments: ["rehearsal"],
  variables: faultVariables,
  // F7 removes every row that a command could have written at its start.
  rebuildsDatabase: true,
  run: async (run: FaultRun): Promise<Outcome> => {
    const { env } = run;
    const chain = openPrivateChain(env);
    const setRight = async () => {
      await chain.setDoors({});
      await chain.client.setIntervalMining({ interval: 1 });
    };
    // An earlier run may have been killed in the middle of a fault.
    await setRight();
    return await withWorld(run, (world) =>
      runScenarios(SCENARIOS, { world: { ...shareWorld(world), env, chain }, ...stageOf(run) }),
    );
  },
} as const;
