// Takes the rehearsal back to its first day: an empty chain, an empty database, a Treasury
// without a balance, and services that have just started. Words after the name say which
// services are deployed, when it isn't all of them. See docs/12 section 1.
import type { Database } from "@azara/db";
import { attesterHeartbeats, heartbeats } from "@azara/db/schema";
import { pause } from "@azara/shared";
import type { Logger } from "@azara/shared";
import { z } from "zod";
import { defineCommand } from "../command.ts";
import { chainAccess } from "../context.ts";
import { databaseAdmin, lockServices, prepareDatabase, rebuildDatabase } from "../database.ts";
import { openRehearsalChain } from "../rehearsal-chain.ts";

const SERVICES = ["api", "indexer", "publisher", "attester"];
/** Without its database a service ends within 25 seconds. After this long, none can write what it remembers. */
const OLD_ONES_GONE_MS = 30_000;
const READY_WITHIN_MS = 5 * 60_000;

export default defineCommand({
  name: "rehearsal-reset",
  variables: { ...chainAccess, ...databaseAdmin, CHAIN_ADMIN_SECRET: z.string().min(32) },
  environments: ["rehearsal"],
  rebuildsDatabase: true,
  run: async ({ env, args, database, log, signal }) => {
    const unknown = args.filter((name) => !SERVICES.includes(name));
    if (unknown.length > 0) throw new Error(`there is no service ${unknown.join(", ")}`);
    const services = args.length > 0 ? args : SERVICES;

    await prepareDatabase(env); // creates the roles when this is the very first run
    const startedAt = Date.now();
    // A service that loses its database ends, and Railway starts it again. See D-47.
    await lockServices(env, true);
    try {
      await openRehearsalChain(env.RPC_URLS_A[0] ?? "", env.CHAIN_ADMIN_SECRET).reset(signal);
      await rebuildDatabase(env);
      log.info("the chain and the database are empty");
      await pause(Math.max(0, startedAt + OLD_ONES_GONE_MS - Date.now()), signal);
      signal.throwIfAborted();
    } finally {
      await lockServices(env, false);
    }
    await waitUntilReady(database, services, startedAt, { log, signal });
    return { passed: true, summary: { services, seconds: Math.round((Date.now() - startedAt) / 1_000) } };
  },
});

/** A service reports when it began to work, which a new one can only do after the lock is gone. */
async function waitUntilReady(
  { db }: Database, services: readonly string[], since: number, { log, signal }: { log: Logger; signal: AbortSignal },
): Promise<void> {
  const deadline = Date.now() + READY_WITHIN_MS;
  for (;;) {
    const beats = await Promise.all([db.select().from(heartbeats), db.select().from(attesterHeartbeats)]);
    const ready = beats.flat().filter(({ detail }) => Date.parse(detail.startedAt ?? "") >= since).map(({ service }) => service);
    const missing = services.filter((name) => !ready.includes(name));
    if (missing.length === 0) return;
    if (Date.now() > deadline) throw new Error(`not ready within five minutes: ${missing.join(", ")}`);
    log.info({ missing }, "waiting for the services");
    await pause(2_000, signal);
    signal.throwIfAborted();
  }
}
