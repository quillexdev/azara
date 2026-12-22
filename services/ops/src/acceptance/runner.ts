// Plays the scenarios of a suite, and keeps what each of them found. See docs/12.
import type { AppEnv } from "@azara/chain/config";
import { toJson } from "@azara/protocol";
import type { Hex } from "@azara/protocol";
import { censor } from "@azara/shared";
import type { Logger } from "@azara/shared";
import type { Outcome, Run } from "../command.ts";

export const TEST_NETWORKS = ["rehearsal", "staging"] as const satisfies readonly AppEnv[];
export const EVERYWHERE = [...TEST_NETWORKS, "production"] as const satisfies readonly AppEnv[];

/** Where a scenario writes down what it did and saw. All of it is public in the end, so it holds no secrets. */
export type Notes = {
  /** A transaction that belongs to the scenario. */
  transaction: (hash: Hex) => void;
  /** Addresses and numbers that prove the result. */
  evidence: (found: Record<string, unknown>) => void;
};

/** For work that several scenarios share. Each of them notes what it uses of the result. */
export const NOWHERE: Notes = { transaction: () => undefined, evidence: () => undefined };

/** Does something the first time that anybody needs it, and gives everybody the same result. */
export function once<T>(make: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () => (made ??= make());
}

export type Scenario<World> = {
  /** For example `C3`, as docs/12 calls it. */
  id: string;
  title: string;
  environments: readonly AppEnv[];
  /** Nothing else may run at the same time. These come last, in the order of the list. */
  isAlone?: boolean;
  /** Throws when something is not as it should be. */
  run: (world: World, notes: Notes) => Promise<void>;
};

/** Thrown by a scenario that can't show anything here. The message says why, and has to be a good reason. */
export class Skipped extends Error {}

export type Finding = {
  id: string;
  title: string;
  result: "passed" | "failed" | "skipped";
  /** Why it failed or was skipped. */
  reason: string | null;
  seconds: number;
  transactions: Hex[];
  evidence: Record<string, unknown>;
};

export type Stage<World> = {
  world: World;
  appEnv: AppEnv;
  log: Logger;
  signal: AbortSignal;
  /** The IDs of those that are wanted. Empty for all of them. */
  only: readonly string[];
};

/** What the runner needs from a command. Words after the name of a suite pick single scenarios of it. */
export const stageOf = ({ env, args, log, signal }: Pick<Run<{ APP_ENV: AppEnv }>, "env" | "args" | "log" | "signal">): Omit<Stage<unknown>, "world"> =>
  ({ appEnv: env.APP_ENV, log, signal, only: args.slice(1) });

/** Plays every scenario and writes one line of JSON for each. Passes when none failed and at least one ran. */
export async function runScenarios<World>(scenarios: readonly Scenario<World>[], stage: Stage<World>): Promise<Outcome> {
  const { only } = stage;
  const unknown = only.filter((wanted) => !scenarios.some(({ id }) => id === wanted));
  if (unknown.length > 0) throw new Error(`this suite has no scenario ${unknown.join(", ")}, only ${scenarios.map(({ id }) => id).join(", ")}`);
  const chosen = scenarios.filter(({ id }) => only.length === 0 || only.includes(id));
  const alone = chosen.filter(({ isAlone }) => isAlone === true);
  const findings = await Promise.all(chosen.filter((scenario) => !alone.includes(scenario)).map((scenario) => play(scenario, stage)));
  for (const scenario of alone) findings.push(await play(scenario, stage));
  const isFine = findings.every(({ result }) => result !== "failed") && findings.some(({ result }) => result === "passed");
  return { passed: isFine, summary: { scenarios: findings } };
}

async function play<World>({ id, title, environments, run }: Scenario<World>, { world, appEnv, log, signal }: Stage<World>): Promise<Finding> {
  const startedAt = performance.now();
  const transactions: Hex[] = [];
  const evidence: Record<string, unknown> = {};
  const finish = (result: Finding["result"], reason: string | null): Finding => {
    const seconds = Math.round(performance.now() - startedAt) / 1_000;
    // Amounts are too large for the numbers of JSON.
    const finding = JSON.parse(toJson({ id, title, result, reason, seconds, transactions, evidence })) as Finding;
    log[result === "failed" ? "error" : "info"](finding, `${id} ${result}`);
    return finding;
  };
  if (!environments.includes(appEnv)) return finish("skipped", `this only means something in ${environments.join(" and ")}`);
  try {
    signal.throwIfAborted();
    await run(world, {
      transaction: (hash) => void transactions.push(hash),
      evidence: (found) => void Object.assign(evidence, found),
    });
    return finish("passed", null);
  } catch (error) {
    const reason = censor(error instanceof Error ? error.message : String(error));
    // Without a reason, nobody could tell whether that was right.
    return finish(error instanceof Skipped && reason !== "" ? "skipped" : "failed", reason);
  }
}
