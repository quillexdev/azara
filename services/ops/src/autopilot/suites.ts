// Runs the test suites of docs/12 as programs of their own, so that none of them can harm the
// autopilot, and reads from `ops_runs` what they found.
import { z } from "zod";
import { lastRun } from "../jobs/runs.ts";
import type { Ops } from "./context.ts";
import type { Progress } from "./steps.ts";
import type { Tools } from "./tools.ts";

/** Longer than any suite takes, even on the public test network with its slow clocks. */
const LIMIT_MS = 12 * 60 * 60_000;

/** The suites that say whether an environment works, see docs/12 section 1. */
export const SUITES = ["acceptance chain", "acceptance api", "acceptance web", "acceptance content"] as const;

export type SuiteOptions = {
  commands: readonly string[];
  /** One that has passed since then doesn't run again. */
  since: Date;
  tools: Pick<Tools, "run">;
  signal: AbortSignal;
};

/** Fails when one of them does, but only after all of them had their turn. */
export async function runSuites({ db, commit }: Ops, { note }: Progress, { commands, since, tools, signal }: SuiteOptions): Promise<void> {
  const problems: string[] = [];
  for (const command of commands) {
    const last = await lastRun(db, command, commit);
    if (last?.passed === true && last.startedAt >= since) continue;
    await note({ message: `Running "${command}".` });
    const startedAt = new Date();
    const hasPassed = await tools.run(command.split(" "), AbortSignal.any([signal, AbortSignal.timeout(LIMIT_MS)])).catch((error: unknown) => {
      signal.throwIfAborted();
      if (error instanceof Error && error.name === "TimeoutError") return false;
      throw error;
    });
    if (hasPassed) continue;
    const run = await lastRun(db, command, commit);
    problems.push(`${command} failed${run !== null && run.startedAt >= startedAt ? explainRun(run.summary) : " without a result"}`);
  }
  if (problems.length > 0) throw new Error(`${problems.join(". ")}.`);
}

const withScenarios = z.object({ scenarios: z.array(z.object({ id: z.string(), result: z.string() })) });
const withError = z.object({ error: z.string() });

/** Which scenarios failed, or why nothing ran at all. */
function explainRun(summary: Record<string, unknown>): string {
  const { data: played } = withScenarios.safeParse(summary);
  const failed = played?.scenarios.filter(({ result }) => result === "failed").map(({ id }) => id) ?? [];
  if (failed.length > 0) return ` in ${failed.join(", ")}`;
  const { data: broken } = withError.safeParse(summary);
  return broken === undefined ? "" : `: ${broken.error}`;
}
