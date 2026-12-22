// Where the launch stands. Every step is a row in `launch_steps` that is written while the step
// works, so a new process goes on where the last one was stopped. See docs/15 section 5.
import type { Db, LaunchStepDetail } from "@azara/db";
import { launchSteps } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import type { LaunchStepId } from "@azara/protocol/launch";
import { censor, pause } from "@azara/shared";
import type { Service } from "@azara/shared";
import { and, eq, inArray } from "drizzle-orm";
import { BaseError } from "viem";

/** What the steps belong to. Another commit is another release, another factory another launch. */
export type Release = { commit: string; factory: Address };

/** The pause between two tries doubles, up to this many times the first one. */
const LONGEST_PAUSE = 10;

/** A problem that no other try can solve. The step stops at once. */
export class NeedsAgent extends Error {}

export type Progress = {
  /** Everything that was noted for this step in this release, also by a process before this one. */
  readonly detail: LaunchStepDetail;
  /**
   * Stores what /launch shows and what the step has to remember. `waiting` is for time and money.
   * Transactions add up, and everything else takes the place of what was there.
   */
  note: (change: LaunchStepDetail, state?: "running" | "waiting") => Promise<void>;
};

export type Step = {
  id: LaunchStepId;
  /** How often it may fail before it needs an agent. */
  tries: number;
  /** Returns the sentence that /launch shows from then on. Whatever it does has to be safe to repeat. */
  run: (progress: Progress, signal: AbortSignal) => Promise<string>;
};

/** One line about an error that anybody may read. The log has the rest. */
export function explain(error: unknown): string {
  const text = error instanceof BaseError ? error.shortMessage : error instanceof Error ? error.message : String(error);
  return censor(text.split("\n")[0] ?? "").slice(0, 300);
}

/**
 * Prepares the steps of a release. What an older one has left unfinished starts over. So does
 * what it has finished, unless `isKept` says that it still counts. After a change of the factory
 * nothing does.
 */
export async function openSteps(db: Db, ids: readonly LaunchStepId[], { commit, factory }: Release, isKept: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    const rows = await tx.select().from(launchSteps).where(inArray(launchSteps.id, [...ids]));
    for (const id of ids) {
      const row = rows.find((step) => step.id === id);
      if (row?.detail.factory === factory && (row.detail.commit === commit || (row.state === "done" && isKept))) continue;
      const fresh = { state: "pending", attempt: 0, detail: { commit, factory }, startedAt: null, finishedAt: null } as const;
      await tx.insert(launchSteps).values({ id, ...fresh }).onConflictDoUpdate({ target: launchSteps.id, set: fresh });
    }
  });
}

/** Lets the autopilot try a step again that has given up. Answers false for any other step. */
export async function setBack(db: Db, id: string): Promise<boolean> {
  const rows = await db
    .update(launchSteps)
    .set({ state: "pending", attempt: 0 })
    .where(and(eq(launchSteps.id, id), eq(launchSteps.state, "needs_agent")))
    .returning({ id: launchSteps.id });
  return rows.length === 1;
}

/** While a step needs an agent, nothing may be sent. See docs/14 section 5. */
export async function isStopped(db: Db): Promise<boolean> {
  return (await db.$count(launchSteps, eq(launchSteps.state, "needs_agent"))) > 0;
}

export async function readStep(db: Db, id: LaunchStepId): Promise<typeof launchSteps.$inferSelect | null> {
  const [row] = await db.select().from(launchSteps).where(eq(launchSteps.id, id));
  return row ?? null;
}

export type RunnerOptions = Pick<Service<unknown>, "log" | "alert" | "signal"> & {
  db: Db;
  /** The pause after the first failure, and between two looks at a step that has given up. */
  retryMs: number;
};

/**
 * Returns a function that works on a step until it is done. A step that needs an agent stays as
 * it is, and nothing after it begins, until `setBack` or a new release starts it again. It only
 * throws when it is told to stop.
 */
export function createRunner({ db, log, alert, signal, retryMs }: RunnerOptions): (step: Step) => Promise<void> {
  /** Returns null when the step is done, and otherwise how long to wait before the next look. */
  const work = async ({ id, tries, run }: Step): Promise<number | null> => {
    const row = await readStep(db, id);
    if (row === null) throw new Error(`nobody has prepared step ${id}`);
    if (row.state === "done") return null;
    if (row.state === "needs_agent") {
      alert("LAUNCH_STOPPED", `step ${id} needs attention: ${row.detail.message ?? "no reason given"}`);
      return retryMs;
    }

    const write = async (values: Partial<typeof launchSteps.$inferInsert>) => {
      await db.update(launchSteps).set(values).where(eq(launchSteps.id, id));
    };
    const detail = { ...row.detail };
    const note: Progress["note"] = async (change, state = "running") => {
      const transactions = [...new Set([...(detail.transactions ?? []), ...(change.transactions ?? [])])];
      Object.assign(detail, change, transactions.length === 0 ? {} : { transactions });
      await write({ state, detail });
    };
    await write({ state: "running", startedAt: row.startedAt ?? new Date() });
    try {
      const message = await run({ detail, note }, signal);
      await write({ state: "done", detail: { ...detail, message }, finishedAt: new Date() });
      log.info({ step: id }, message);
      return null;
    } catch (error) {
      signal.throwIfAborted(); // being stopped is no failure
      const failures = row.attempt + 1;
      const isOver = error instanceof NeedsAgent || failures >= tries;
      const reason = explain(error);
      log.warn({ err: error, step: id, failures }, isOver ? "a step has given up" : "a step failed");
      await write({
        state: isOver ? "needs_agent" : "waiting",
        attempt: failures,
        detail: { ...detail, message: isOver ? reason : `Trying again after a problem: ${reason}` },
      });
      return isOver ? 0 : retryMs * Math.min(2 ** (failures - 1), LONGEST_PAUSE);
    }
  };

  return async (step) => {
    for (;;) {
      signal.throwIfAborted();
      const wait = await work(step).catch((error: unknown) => {
        signal.throwIfAborted();
        log.error({ err: error, step: step.id }, "could not store where the launch stands");
        return retryMs;
      });
      if (wait === null) return;
      await pause(wait, signal);
    }
  };
}
