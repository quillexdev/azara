// The autopilot: one process that brings Azara onto its network and then keeps it going. The
// steps of the launch follow each other, and the regular jobs run beside them from the start.
import { readSetting } from "@azara/db";
import { MAINNET_STEPS, TESTNET_STEPS } from "@azara/protocol/launch";
import { repeat, startService } from "@azara/shared";
import { z } from "zod";
import { openChain } from "../context.ts";
import { loadBuilds } from "../contracts/build.ts";
import { databaseAdmin } from "../database.ts";
import { backupFolderOf, backupVariables, createBackupJob } from "../jobs/database-backup.ts";
import { createDriftCheck } from "../jobs/drift-check.ts";
import { watchGas } from "../jobs/gas-watch.ts";
import { createRecomputeAudit } from "../jobs/recompute-audit.ts";
import { keepRunning } from "../jobs/runs.ts";
import { createOps, opsVariables } from "./context.ts";
import { hasFactory } from "./funds.ts";
import { checkGate } from "./gate.ts";
import { launchMainnet } from "./mainnet.ts";
import { paceOf } from "./pace.ts";
import type { Pace } from "./pace.ts";
import { askPeer, hasDone } from "./peer.ts";
import { createPulseWatch } from "./services.ts";
import { createRunner, openSteps, readStep } from "./steps.ts";
import { keepGateFresh, launchTestnet } from "./testnet.ts";
import { TOOLS } from "./tools.ts";
import type { Tools } from "./tools.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const variables = {
  ...opsVariables, ...backupVariables,
  DATABASE_ADMIN_URL: databaseAdmin.DATABASE_ADMIN_URL,
  /** How long the rehearsal watches its test distributors. The other environments refuse to start with it. */
  SOAK_SECONDS: z.coerce.number().int().positive().optional(),
};

/** The tests give it other tools, and hurry it. */
export function startAutopilot(tools: Tools = TOOLS, hurry: Partial<Pace> = {}): Promise<never> {
  return startService({
    name: "ops", variables, singleton: true,
    prepare: async (env, options) => ({
      pace: { ...paceOf(env.APP_ENV, env.SOAK_SECONDS ?? null), ...hurry }, builds: loadBuilds(), ...(await openChain(env, options)),
    }),
    run: async (service, { pace, ...parts }) => {
      const { env, signal, log, alert, database: { db } } = service;
      const ops = createOps(env, service, parts);
      const { commit, config: { appEnv, factory } } = ops;
      const isProduction = appEnv === "production";

      // Once mainnet has its factory, a new version changes nothing about how that came to be. The
      // test network goes through everything again until the launch of mainnet is over.
      const isKept = isProduction ? await hasFactory(ops) : hasDone(await readSetting(db, "peer"), "M6");
      await openSteps(db, (isProduction ? MAINNET_STEPS : TESTNET_STEPS).map(({ id }) => id), { commit, factory }, isKept);
      const work = createRunner({ db, log, alert, signal, retryMs: pace.retryMs });

      const every = (name: string, everyMs: number, limitMs: number, round: (signal: AbortSignal) => Promise<void>) =>
        repeat({ name, everyMs, limitMs, signal, log, alert, alarmAfterMs: 3 * Math.max(everyMs, 5 * MINUTE) }, round);
      const checkOwnHalf = async (roundSignal: AbortSignal) => {
        if ((await readStep(db, "M3"))?.state !== "done") await checkGate(ops, tools, roundSignal);
      };
      const backup = createBackupJob(ops.database, { url: env.DATABASE_ADMIN_URL, folder: backupFolderOf(env) });
      await Promise.all([
        isProduction ? launchMainnet(ops, pace, tools, work) : launchTestnet(ops, pace, tools, work),
        every("peer", pace.peerMs, 30 * SECOND, (roundSignal) => askPeer(ops, roundSignal)),
        every("gate", pace.gateMs, 5 * MINUTE, isProduction ? checkOwnHalf : (roundSignal) => keepGateFresh(ops, tools, roundSignal)),
        every("gas-watch", 5 * MINUTE, 10 * MINUTE, (roundSignal) => watchGas(ops, roundSignal)),
        every("services", 5 * MINUTE, MINUTE, createPulseWatch(ops)),
        keepRunning(ops, createDriftCheck(ops), { everyMs: pace.driftMs, retryMs: Math.min(pace.driftMs, 5 * MINUTE) }, signal),
        keepRunning(ops, createRecomputeAudit(ops), { everyMs: DAY, retryMs: HOUR }, signal),
        keepRunning(ops, backup, { everyMs: DAY, retryMs: HOUR }, signal),
      ]);
    },
  });
}
