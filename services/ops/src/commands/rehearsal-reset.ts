// Takes the rehearsal back to its first day: an empty chain, an empty database, a Treasury
// without a balance, and services that have just started. See docs/12 section 1.
import type { Database } from "@azara/db";
import { attesterHeartbeats, heartbeats } from "@azara/db/schema";
import { pause } from "@azara/shared";
import type { Logger } from "@azara/shared";
import { z } from "zod";
import { defineCommand } from "../command.ts";
import { chainAccess } from "../context.ts";
import { databaseAdmin, lockServices, rebuildDatabase, setUpDatabase } from "../database.ts";
import { Railway, RAILWAY_API } from "../railway.ts";
import { openRehearsalChain } from "../rehearsal-chain.ts";

const SERVICES = ["api", "indexer", "publisher", "attester"];
/** Longer than a service takes to stop, so that none of them can write what it still remembers. */
const OLD_ONES_GONE_MS = 30_000;
const READY_WITHIN_MS = 5 * 60_000;

export default defineCommand({
  name: "rehearsal-reset",
  variables: {
    ...chainAccess,
    ...databaseAdmin,
    CHAIN_ADMIN_SECRET: z.string().min(32),
    RAILWAY_TOKEN: z.string().min(1),
    RAILWAY_API_URL: z.url().default(RAILWAY_API),
  },
  environments: ["rehearsal"],
  rebuildsDatabase: true,
  run: async ({ env, database, log, signal }) => {
    const railway = new Railway(env.RAILWAY_TOKEN, env.RAILWAY_API_URL);
    const deployed = await railway.services();
    const toRestart = SERVICES.map((name) => {
      const deploymentId = deployed.find((service) => service.name === name)?.deploymentId;
      if (deploymentId === undefined || deploymentId === null) throw new Error(`the service ${name} is not deployed in this environment`);
      return { name, deploymentId };
    });

    await setUpDatabase(env); // creates the roles when this is the very first run
    const startedAt = Date.now();
    await lockServices(env, true);
    try {
      await openRehearsalChain(env.RPC_URLS_A[0] ?? "", env.CHAIN_ADMIN_SECRET).reset(signal);
      await rebuildDatabase(env);
      log.info("the chain and the database are empty");
      for (const { deploymentId } of toRestart) await railway.restart(deploymentId);
      await pause(Math.max(0, startedAt + OLD_ONES_GONE_MS - Date.now()), signal);
      signal.throwIfAborted();
    } finally {
      await lockServices(env, false);
    }
    await waitUntilReady(database, startedAt, { log, signal });
    return { passed: true, summary: { restarted: SERVICES, seconds: Math.round((Date.now() - startedAt) / 1_000) } };
  },
});

/** A service reports for the first time once it works, and says when it started. */
async function waitUntilReady({ db }: Database, since: number, { log, signal }: { log: Logger; signal: AbortSignal }): Promise<void> {
  const deadline = Date.now() + READY_WITHIN_MS;
  for (;;) {
    const beats = await Promise.all([db.select().from(heartbeats), db.select().from(attesterHeartbeats)]);
    const ready = beats.flat().filter(({ detail }) => Date.parse(detail.startedAt ?? "") >= since).map(({ service }) => service);
    const missing = SERVICES.filter((name) => !ready.includes(name));
    if (missing.length === 0) return;
    if (Date.now() > deadline) throw new Error(`not ready within five minutes: ${missing.join(", ")}`);
    log.info({ missing }, "waiting for the services");
    await pause(5_000, signal);
    signal.throwIfAborted();
  }
}
