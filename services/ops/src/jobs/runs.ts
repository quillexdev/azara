// The regular jobs. Each has a schedule of its own, and what it found is a row in `ops_runs`, the
// same as for a command. The rows also say when it is due again, so a restart neither repeats
// a job nor puts it off. See docs/06 section 7.
import type { Db } from "@azara/db";
import { opsRuns } from "@azara/db/schema";
import { toJson } from "@azara/protocol";
import { reasonOf, repeat } from "@azara/shared";
import type { AlertCode, Logger, Raise } from "@azara/shared";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import type { Outcome } from "../command.ts";

const LOOK_EVERY_MS = 15_000;
/** To look up when a job ran last, and to store how it went. */
const STORE_MS = 60_000;

export type Job = {
  /** The same as the name of its command. */
  name: string;
  /** A run that takes longer is stopped and counts as failed. */
  limitMs: number;
  /** Returns null when there is nothing to do yet. Then it counts as not run at all. */
  run: (signal: AbortSignal) => Promise<Outcome | null>;
  /** Does all of it at once, for somebody who asks. Only for a job whose regular runs do a part each. */
  runAll?: (signal: AbortSignal) => Promise<Outcome | null>;
  /** Raised at once when a run breaks off. Any other job may try again before somebody is called. */
  alarm?: { code: AlertCode; message: string };
};

/** How long to wait after a run that passed, and after one that didn't. */
export type Schedule = { everyMs: number; retryMs: number };

export type Place = { db: Db; commit: string; log: Logger; alert: Raise };

/** The newest run of a command that has ended, of one version or of any. */
export async function lastRun(db: Db, command: string, commit?: string): Promise<typeof opsRuns.$inferSelect | null> {
  const ended = and(eq(opsRuns.command, command), isNotNull(opsRuns.passed), commit === undefined ? undefined : eq(opsRuns.commit, commit));
  const [row] = await db.select().from(opsRuns).where(ended).orderBy(desc(opsRuns.id)).limit(1);
  return row ?? null;
}

/** A run that found something hasn't passed either. Only one that broke off has an error. */
const hasBrokenOff = (run: typeof opsRuns.$inferSelect | null): boolean => typeof run?.summary.error === "string";

/** Runs a job because somebody asked for it, and not because it was due. */
export async function runOnce({ run, runAll = run }: Job, signal: AbortSignal): Promise<Outcome> {
  const outcome = await runAll(signal);
  if (outcome === null) throw new Error("there is nothing to look at yet");
  return outcome;
}

/** Runs a job whenever it is due, until `signal` fires. A job that throws only spoils its own run. */
export async function keepRunning(place: Place, job: Job, { everyMs, retryMs }: Schedule, signal: AbortSignal): Promise<void> {
  const { db, log, alert } = place;
  const { name, limitMs, alarm = { code: "TASK_FAILING", message: `the job "${name}" broke off more than once in a row` } } = job;
  await repeat({ name, everyMs: Math.min(LOOK_EVERY_MS, everyMs), limitMs: limitMs + STORE_MS, signal, log, alert }, async (roundSignal) => {
    const last = await lastRun(db, name);
    const pause = last?.passed === true ? everyMs : retryMs;
    if (last !== null && Date.now() - last.startedAt.getTime() < pause) return;
    await runAndStore(place, job, roundSignal, (reason) => {
      if (job.alarm !== undefined || hasBrokenOff(last)) alert(alarm.code, alarm.message, { job: name, reason });
    });
  });
}

async function runAndStore(
  { db, commit, log }: Place, { name, limitMs, run }: Job, signal: AbortSignal, onFailure: (reason: string) => void,
): Promise<void> {
  const startedAt = new Date();
  const outcome = await run(AbortSignal.any([signal, AbortSignal.timeout(limitMs)])).catch((error: unknown): Outcome => {
    signal.throwIfAborted();
    log.error({ err: error, job: name }, "a job failed");
    const reason = reasonOf(error);
    onFailure(reason);
    return { passed: false, summary: { error: reason } };
  });
  if (outcome === null) return;
  const summary = JSON.parse(toJson(outcome.summary)) as Outcome["summary"];
  await db.insert(opsRuns).values({ command: name, commit, passed: outcome.passed, summary, startedAt, finishedAt: new Date() });
}
