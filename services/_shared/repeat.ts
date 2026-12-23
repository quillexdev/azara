import { setTimeout as sleep } from "node:timers/promises";
import type { Raise } from "./alerts.ts";
import { reasonOf } from "./log.ts";
import type { Logger } from "./log.ts";

const LONGEST_PAUSE_MS = 60_000;
/** How long a task may go on after its time limit before the process is taken to be stuck. */
const GRACE_MS = 60_000;
/** A task that fails for longer than this needs a look from outside. */
const ALARM_AFTER_MS = 5 * 60_000;

export type RepeatOptions = {
  name: string;
  everyMs: number;
  /** One round is told to stop after this long. */
  limitMs: number;
  signal: AbortSignal;
  log: Logger;
  alert?: Raise;
  alarmAfterMs?: number;
};

/** Waits, and returns early when `signal` fires. */
export async function pause(ms: number, signal: AbortSignal): Promise<void> {
  await sleep(ms, undefined, { signal }).catch(() => undefined);
}

/** How long after its start the next round begins. After a failure that is a minute at most, also for a task whose turn comes once an hour. */
export const pauseAfter = (failures: number, everyMs: number): number =>
  (failures === 0 ? everyMs : Math.min(everyMs * 2 ** failures, LONGEST_PAUSE_MS));

/**
 * Runs `round` again and again until `signal` fires. A round that fails is logged and
 * tried again, each time after a longer pause.
 */
export async function repeat(options: RepeatOptions, round: (signal: AbortSignal) => Promise<void>): Promise<void> {
  const { name, everyMs, limitMs, signal, log, alert, alarmAfterMs = ALARM_AFTER_MS } = options;
  const isStopped = () => signal.aborted;
  let failures = 0;
  let failingSince = 0;
  while (!isStopped()) {
    const startedAt = Date.now();
    // A round that ignores its limit would block this task for good. Railway starts a new process.
    const stuck = setTimeout(() => {
      log.fatal({ task: name }, "a round never ended, so this process gives up");
      process.exit(1);
    }, limitMs + GRACE_MS);
    try {
      await round(AbortSignal.any([signal, AbortSignal.timeout(limitMs)]));
      failures = 0;
    } catch (error) {
      if (isStopped()) return;
      if (failures === 0) failingSince = startedAt;
      failures += 1;
      log.warn({ err: error, task: name, failures }, "a round failed");
      if (Date.now() - failingSince > alarmAfterMs) {
        alert?.("TASK_FAILING", `the task "${name}" has not worked for minutes`, { task: name, reason: reasonOf(error) });
      }
    } finally {
      clearTimeout(stuck);
    }
    await pause(Math.max(failures > 0 ? 1_000 : 0, pauseAfter(failures, everyMs) - (Date.now() - startedAt)), signal);
  }
}
