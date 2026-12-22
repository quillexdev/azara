// F10 of docs/12, and with it the first day of an environment: nothing exists, the owner pays
// after a minute, and the autopilot does the rest on its own, although it is killed again and
// again. It runs every suite of the public environments as one of its steps.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Db } from "@azara/db";
import { launchSteps, opsRuns, outboxTxs } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import { factoryAbi } from "@azara/protocol/abi";
import { pause } from "@azara/shared";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import pg from "pg";
import { z } from "zod";
import { SUITES } from "../autopilot/suites.ts";
import { TOOLS } from "../autopilot/tools.ts";
import type { Outcome, Run } from "../command.ts";
import { lowercase, openChain, rehearsalAccess, treasuryAccess } from "../context.ts";
import { planContracts } from "../contracts/plan.ts";
import { databaseAdmin } from "../database.ts";
import { must, mustEqual } from "./check.ts";
import { crewOf } from "./faults/control.ts";
import { runScenarios, stageOf } from "./runner.ts";
import type { Notes, Scenario } from "./runner.ts";

const variables = { ...rehearsalAccess, ...treasuryAccess, ...databaseAdmin, APP_COMMIT: z.string().min(7) };
type LaunchRun = Run<z.infer<z.ZodObject<typeof variables>>>;

const MAIN = fileURLToPath(new URL("../main.ts", import.meta.url));
/** docs/12 section 1. */
const OWNER_PAYS_AFTER_MS = 60_000;
/** Far enough into a suite for it to have epochs under way. */
const MIDDLE_OF_SUITE_MS = 20_000;
const START_AGAIN_MS = 1_000;
const STOP_WITHIN_MS = 30_000;
const LOOK_EVERY_MS = 1_000;
const LONGEST_MS = 2 * 60 * 60_000;

/** What the autopilot is doing when it dies, once for each of these. */
const DEATHS = [
  "T1 running", "T1 waiting", "T2 running", "T2 transaction", "T3 running", "T4 running", "T4 transaction", "T5 running",
  "T6 running", "T6 transaction", "T6 suite", "T7 running", "T7 transaction", "T7 waiting", "T8 running",
];

/** Lets the database tell what the autopilot does, at the moment that it is stored. The next reset removes this as well. */
const TELL = (treasury: Address) => `
  create function tell_launch() returns trigger language plpgsql as $$ begin
    perform pg_notify('launch', case tg_nargs when 0 then concat(to_jsonb(new) ->> 'id', ' ', to_jsonb(new) ->> 'state') else tg_argv[0] end);
    return new;
  end $$;
  create trigger tell_launch after update on launch_steps for each row when (new.state in ('running', 'waiting')) execute function tell_launch();
  create trigger tell_launch after insert or update on outbox_txs for each row when (new.status = 'sent' and new.sender = '${treasury}') execute function tell_launch('transaction');
  create trigger tell_launch after insert on ops_runs for each row when (new.command = '${SUITES[0]}') execute function tell_launch('suite');
  listen launch;`;
const STOP_TELLING = "drop function if exists tell_launch cascade";

/**
 * Runs the autopilot as a platform does, which starts it again whatever ended it. Its suites are
 * in one group with it, because a container that is killed takes everything along.
 */
class Autopilot {
  /** What it did each time that it was killed. */
  readonly deaths: string[] = [];
  /** How often it ended on its own. It never should. */
  crashes = 0;
  readonly #beforeStart: () => Promise<void>;
  readonly #work: Promise<void>;
  /** Whoever ends the process takes it from here first. */
  #child: ChildProcess | null = null;
  #isWanted = true;

  constructor(beforeStart: () => Promise<void>) {
    this.#beforeStart = beforeStart;
    this.#work = this.#keepRunning();
  }

  async #keepRunning(): Promise<void> {
    while (this.#isWanted) {
      const child = spawn(process.execPath, [MAIN, "autopilot"], { detached: true, stdio: ["ignore", "inherit", "inherit", "ipc"] });
      this.#child = child;
      await once(child, "exit");
      if (this.#take() !== null) this.crashes++;
      await sleep(START_AGAIN_MS);
      await this.#beforeStart();
    }
  }

  #take(): ChildProcess | null {
    const child = this.#child;
    this.#child = null;
    return child;
  }

  /** Kills it the first time that it does this. While it is dead already, somebody has to say so once more. */
  kill(doing: string): void {
    if (this.#child === null || !DEATHS.includes(doing) || this.deaths.includes(doing)) return;
    this.deaths.push(doing);
    killGroup(this.#take());
  }

  async stop(): Promise<void> {
    this.#isWanted = false;
    const child = this.#take();
    child?.kill("SIGTERM");
    const hasEnded = await Promise.race([this.#work.then(() => true), sleep(STOP_WITHIN_MS, false)]);
    if (!hasEnded) killGroup(child);
  }
}

function killGroup(child: ChildProcess | null): void {
  if (child?.pid !== undefined) process.kill(-child.pid, "SIGKILL");
}

async function surviveEveryStep(run: LaunchRun, notes: Notes): Promise<void> {
  const { env, database: { db }, log, signal } = run;
  const treasury = lowercase(env.DEPLOYER_PRIVATE_KEY.address);
  must((await crewOf(env, "ops")).working === null, "another autopilot is at work. This one would wait for it to end");
  must(await TOOLS.run(["rehearsal-reset"], signal), "the environment could not be emptied");

  /** When each step was done, as the database had it after every death. */
  const doneAt = new Map<string, Set<string>>();
  const lookBack = async () => {
    for (const { id, state, finishedAt } of await db.select().from(launchSteps)) {
      if (state === "done") doneAt.set(id, (doneAt.get(id) ?? new Set()).add(String(finishedAt?.toISOString())));
    }
  };
  const listener = new pg.Client({ connectionString: env.DATABASE_ADMIN_URL });
  listener.on("error", (error) => {
    log.warn({ err: error }, "the database no longer tells what the autopilot does");
  });
  await listener.connect();
  await listener.query(TELL(treasury));
  const startedAt = Date.now();
  const autopilot = new Autopilot(() => lookBack().catch((error: unknown) => {
    log.warn({ err: error }, "could not see which steps were done");
  }));
  let current = "";
  listener.on("notification", ({ payload = "" }) => {
    const [id = "", state] = payload.split(" ");
    if (state !== undefined) {
      if (id !== "T5") current = id; // the only step beside the others
      autopilot.kill(payload);
    } else if (payload === "suite") {
      setTimeout(() => { autopilot.kill(`${current} suite`); }, MIDDLE_OF_SUITE_MS).unref();
    } else {
      autopilot.kill(`${current} ${payload}`);
    }
  });
  const play = async (): Promise<boolean> => {
    await untilStep(run, "T1", "waiting", startedAt);
    const wasReady = await TOOLS.run(["acceptance", "pre-contract"], signal);
    await pause(Math.max(0, startedAt + OWNER_PAYS_AFTER_MS - Date.now()), signal);
    must(await TOOLS.run(["rehearsal-fund"], signal), "the Treasury got no money");
    await untilStep(run, "T8", "done", startedAt);
    return wasReady;
  };
  const isReady = await play().finally(async () => {
    await autopilot.stop();
    await listener.query(STOP_TELLING).finally(() => listener.end());
  });

  await lookBack();
  const steps = await db.select().from(launchSteps).orderBy(asc(launchSteps.id));
  notes.evidence({
    killed: autopilot.deaths, seconds: Math.round((Date.now() - startedAt) / 1_000),
    steps: Object.fromEntries(steps.map(({ id, finishedAt, detail }) => [id, { finishedAt, message: detail.message }])),
  });
  mustEqual("how often the autopilot ended on its own", autopilot.crashes, 0);
  mustEqual("what the autopilot did when it was killed", [...autopilot.deaths].sort(), [...DEATHS].sort());
  mustEqual("the steps that were done more than once", [...doneAt].filter(([, times]) => times.size > 1).map(([id]) => id), []);
  notes.evidence(await compareTransactions(run, treasury, notes));
  notes.evidence({ suites: await compareSuites(db) });
  must(isReady, "the environment was not ready before its contracts existed, see the suite pre-contract");
}

/** Waits for a step, and stops at once when any of them has given up. */
async function untilStep({ database: { db }, signal }: LaunchRun, wanted: string, state: string, startedAt: number): Promise<void> {
  for (;;) {
    const steps = await db.select().from(launchSteps);
    const stuck = steps.find((step) => step.state === "needs_agent");
    if (stuck !== undefined) throw new Error(`the autopilot gave up at ${stuck.id}: ${stuck.detail.message ?? "no reason given"}`);
    if (steps.find(({ id }) => id === wanted)?.state === state) return;
    if (Date.now() - startedAt > LONGEST_MS) throw new Error(`${wanted} was not ${state} within ${LONGEST_MS / 60_000} minutes`);
    await pause(LOOK_EVERY_MS, signal);
    signal.throwIfAborted();
  }
}

/** Every suite has passed once, because one that has passed must not run again after a death. Returns how many seconds each took. */
async function compareSuites(db: Db): Promise<Record<string, number>> {
  const wanted: string[] = [...SUITES, "canary"];
  const passed = (await db.select().from(opsRuns).where(eq(opsRuns.passed, true))).filter(({ command }) => wanted.includes(command));
  mustEqual("the suites that have passed", passed.map(({ command }) => command).sort(), [...wanted].sort());
  return Object.fromEntries(passed.map(({ command, startedAt, finishedAt }) => [command, Math.round((Number(finishedAt) - Number(startedAt)) / 1_000)]));
}

/** The chain has exactly what the Treasury has noted, every contract was created once, and so was every distributor. */
async function compareTransactions({ env, database: { db }, log, signal }: LaunchRun, treasury: Address, notes: Notes): Promise<Record<string, unknown>> {
  const { client, config } = await openChain(env, { log, signal });
  const isSigned = and(eq(outboxTxs.sender, treasury), isNotNull(outboxTxs.nonce));
  const rows = await db.select().from(outboxTxs).where(isSigned).orderBy(asc(outboxTxs.nonce));
  mustEqual("the nonces of the Treasury", rows.map(({ nonce }) => nonce), rows.map((_, i) => i));
  mustEqual("transactions that were not confirmed", rows.filter(({ status }) => status !== "confirmed").map(({ purpose }) => purpose), []);
  mustEqual("how many transactions the Treasury has sent", await client.getTransactionCount({ address: treasury }), rows.length);
  for (const { txHash } of rows) if (txHash !== null) notes.transaction(txHash);

  const contracts = planContracts(config.appEnv, treasury);
  mustEqual("the contracts that were created", rows.filter(({ toAddress }) => toAddress === null).map(({ purpose }) => purpose), contracts.map(({ purpose }) => purpose));
  const created = await client.getContractEvents({
    abi: factoryAbi, address: config.factory, eventName: "DistributorCreated", args: { owner: treasury }, fromBlock: 0n,
  });
  const wanted = rows.filter(({ purpose }) => purpose.endsWith(":create")).map(({ purpose }) => purpose);
  mustEqual("how many distributors the Treasury owns", created.length, wanted.length);
  return { contracts: contracts.map(({ name, address }) => `${name} at ${address}`), distributors: wanted, transactions: rows.length };
}

const SCENARIOS: readonly Scenario<LaunchRun>[] = [
  { id: "F10", title: "Kill the autopilot at every step of the launch, and do nothing twice", environments: ["rehearsal"], run: surviveEveryStep },
];

export const launchSuite = {
  environments: ["rehearsal"],
  variables,
  rebuildsDatabase: true,
  run: (run: LaunchRun): Promise<Outcome> => runScenarios(SCENARIOS, { world: run, ...stageOf(run) }),
} as const;
