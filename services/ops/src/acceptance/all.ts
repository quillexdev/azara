// The complete rehearsal of docs/12 section 1, from an empty environment. Each suite is a program
// of its own, as it is for the autopilot. This one has to pass three times in a row before a
// version may go to a public network.
import { z } from "zod";
import { hasFactory } from "../autopilot/funds.ts";
import { SUITES } from "../autopilot/suites.ts";
import { TOOLS } from "../autopilot/tools.ts";
import type { Outcome, Run } from "../command.ts";
import { chainAccess, openChain } from "../context.ts";
import { lastRun } from "../jobs/runs.ts";

const variables = { ...chainAccess, APP_COMMIT: z.string().min(7) };
type AllRun = Run<z.infer<z.ZodObject<typeof variables>>>;

/** The autopilot plays most suites during its launch. The last one takes the database apart. */
const DURING_LAUNCH = ["acceptance pre-contract", ...SUITES, "canary"];
const AFTER_LAUNCH = ["acceptance contracts", "acceptance engine", "acceptance faults"];

async function play({ env, database: { db }, log, signal }: AllRun): Promise<Outcome> {
  const startedAt = new Date();
  await TOOLS.run(["acceptance", "launch"], signal);
  // What failed is found below. Without contracts, nothing else could show anything.
  if (await hasFactory(await openChain(env, { log, signal }))) {
    for (const command of AFTER_LAUNCH) await TOOLS.run(command.split(" "), signal);
  }
  const commands = ["acceptance launch", ...DURING_LAUNCH, ...AFTER_LAUNCH];
  const suites = await Promise.all(commands.map(async (command) => ({ command, ...summarize(await lastRun(db, command, env.APP_COMMIT), startedAt) })));
  return {
    passed: suites.every(({ passed }) => passed),
    summary: { seconds: Math.round((Date.now() - startedAt.getTime()) / 1_000), suites },
  };
}

const scenario = z.object({
  id: z.string(), result: z.string(), reason: z.string().nullable(), seconds: z.number(),
  evidence: z.object({ repeatedAfter: z.unknown() }).partial().nullish(),
});
const withScenarios = z.object({
  scenarios: z.array(scenario.transform(({ evidence, ...rest }) => (evidence?.repeatedAfter === undefined ? rest : { ...rest, repeatedAfter: evidence.repeatedAfter }))),
});

/**
 * Leaves out the evidence, which is in the line that each scenario has written. Only a first try
 * that failed stays, because a scenario that needed a second one is no clean pass.
 */
export function summarize(run: Awaited<ReturnType<typeof lastRun>>, since: Date): { passed: boolean; [detail: string]: unknown } {
  if (run === null || run.startedAt < since) return { passed: false, error: "it has not run" };
  const { passed, summary, startedAt, finishedAt } = run;
  const { data } = withScenarios.safeParse(summary);
  return { passed: passed === true, seconds: Math.round((Number(finishedAt) - Number(startedAt)) / 1_000), ...(data ?? { summary }) };
}

export const allSuite = { environments: ["rehearsal"], variables, rebuildsDatabase: true, run: play } as const;
