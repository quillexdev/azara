// T1 to T8: the whole of Azara on the test network, or on the private chain of the rehearsal.
// See docs/15 section 5.
import { readSetting } from "@azara/db";
import { launchSteps } from "@azara/db/schema";
import { eq, sql } from "drizzle-orm";
import type { Ops } from "./context.ts";
import { checkDeployment, createFactory, publishSources, supplyServices } from "./deployment.ts";
import { waitForFunds } from "./funds.ts";
import { checkGate, summarize } from "./gate.ts";
import type { Pace } from "./pace.ts";
import { watchTestNetwork } from "./soak.ts";
import { readStep } from "./steps.ts";
import type { Step } from "./steps.ts";
import { runSuites, SUITES } from "./suites.ts";
import type { Tools } from "./tools.ts";

const LONG_AGO = new Date(0);

export async function launchTestnet(ops: Ops, pace: Pace, tools: Tools, work: (step: Step) => Promise<void>): Promise<void> {
  await work({ id: "T1", tries: Infinity, run: (progress, signal) => waitForFunds(ops, progress, signal, { everyMs: pace.balanceMs }) });
  await work({ id: "T2", tries: 3, run: (progress, signal) => createFactory(ops, pace, progress, signal) });
  await work({ id: "T3", tries: 3, run: () => checkDeployment(ops) });
  await work({ id: "T4", tries: 6, run: (progress, signal) => supplyServices(ops, pace, progress, signal) });
  const test = async () => {
    await work({
      id: "T6", tries: 3,
      run: async (progress, signal) => {
        await runSuites(ops, progress, { commands: [...SUITES, "canary"], since: LONG_AGO, tools, signal });
        return "Every test passed, and a first small epoch was paid out as mainnet will do it.";
      },
    });
    await work({ id: "T7", tries: 5, run: (progress, signal) => watchTestNetwork(ops, progress, signal, pace) });
    await work({ id: "T8", tries: Infinity, run: async (_, signal) => summarize(await checkGate(ops, tools, signal)) });
  };
  // The explorer may be away for hours, and nothing else depends on it.
  await Promise.all([work({ id: "T5", tries: Infinity, run: (progress, signal) => publishSources(ops, progress, signal) }), test()]);
}

/**
 * After T8, the gate is checked again and again, because what production says about itself changes.
 * Once its contracts exist, nothing can close it any more.
 */
export async function keepGateFresh(ops: Ops, tools: Tools, signal: AbortSignal): Promise<void> {
  const { db } = ops;
  const [step, peer] = await Promise.all([readStep(db, "T8"), readSetting(db, "peer")]);
  const isUsed = peer?.siteOpen === true || peer?.steps.find(({ id }) => id === "M3")?.state === "done";
  if (step?.state !== "done" || isUsed) return;
  const message = summarize(await checkGate(ops, tools, signal));
  await db.update(launchSteps).set({ detail: sql`${launchSteps.detail} || ${JSON.stringify({ message })}::jsonb` }).where(eq(launchSteps.id, "T8"));
}
