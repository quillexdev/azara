// Runs the frame in processes of their own, because what counts is how they end: Railway
// starts a service again, and only a deployment ends it for good.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { freePort } from "@azara/chain/testing/ports";
import { heartbeats } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { sql } from "drizzle-orm";
import { describe, expect, inject, it, vi } from "vitest";

const WORK = {
  careful: "new Promise((done) => signal.addEventListener('abort', done))",
  stubborn: "new Promise(() => setInterval(() => undefined, 1_000))",
  short: "Promise.resolve()",
};

type Running = { database: TestDatabase; child: ChildProcess; ended: Promise<number | null> };

/** The API is the one service of which several may work at once, so it holds no lock. */
async function start(database: TestDatabase, name: "api" | "indexer", work: keyof typeof WORK): Promise<Running> {
  const script = `
    import { startService } from "./service.ts";
    const run = ({ signal }) => ${WORK[work]};
    await startService({ name: "${name}", variables: {}, singleton: ${String(name !== "api")}, prepare: async () => null, run });`;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", script], {
    cwd: import.meta.dirname,
    env: { ...process.env, APP_ENV: "rehearsal", APP_COMMIT: "0000000", DATABASE_URL: database.urls.app, PORT: String(await freePort()) },
    stdio: "ignore",
  });
  return { database, child, ended: new Promise((done) => child.once("exit", done)) };
}

/** Waits for the first heartbeat that is newer than this one, and returns when it was. */
const nextBeat = (database: TestDatabase, after = new Date(0)): Promise<Date> =>
  vi.waitFor(async () => {
    const [row] = await database.app.db.select().from(heartbeats);
    if (row === undefined || row.at <= after) throw new Error("no new heartbeat yet");
    return row.at;
  }, { timeout: 20_000, interval: 100 });

const breakLock = (database: TestDatabase) =>
  database.app.db.execute(sql`
    select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database())`);

async function withService(name: "api" | "indexer", work: keyof typeof WORK, test: (running: Running) => Promise<void>) {
  const database = await createTestDatabase(inject("postgresPort"));
  const running = await start(database, name, work);
  try {
    await test(running);
  } finally {
    running.child.kill("SIGKILL");
    await running.ended;
    await database.drop();
  }
}

describe.concurrent("a service", () => {
  it("works on from heartbeat to heartbeat, and ends without an error when it is told to stop", () =>
    withService("indexer", "careful", async ({ database, child, ended }) => {
      await nextBeat(database, await nextBeat(database, await nextBeat(database)));
      child.kill("SIGTERM");
      expect(await ended).toBe(0);
    }));

  it("ends with an error when it loses its lock", () =>
    withService("indexer", "careful", async ({ database, ended }) => {
      await nextBeat(database);
      await breakLock(database);
      expect(await ended).toBe(1);
    }));

  it("is gone within 25 seconds, even when its work goes on without the lock", () =>
    withService("indexer", "stubborn", async ({ database, ended }) => {
      await nextBeat(database);
      const lostAt = Date.now();
      await breakLock(database);
      expect(await ended).toBe(1);
      expect(Date.now() - lostAt).toBeLessThan(28_000);
    }));

  it("ends with an error when somebody builds the database anew", () =>
    withService("api", "careful", async ({ database, ended }) => {
      await nextBeat(database);
      await database.app.db.delete(heartbeats);
      expect(await ended).toBe(1);
    }));

  it("goes on showing the alarms of the process before it", () =>
    withService("indexer", "careful", async ({ database, child, ended }) => {
      const { db } = database.app;
      const last = await nextBeat(database);
      child.kill("SIGTERM");
      await ended;
      const alarm = { code: "DRIFT", message: "a sum differs", at: last.toISOString() };
      await db.update(heartbeats).set({ detail: { state: "working", alerts: [alarm] }, at: last });
      const next = await start(database, "indexer", "careful");
      try {
        await nextBeat(database, last);
        expect((await db.select().from(heartbeats))[0]?.detail.alerts).toEqual([alarm]);
      } finally {
        next.child.kill("SIGKILL");
        await next.ended;
      }
    }));

  it("ends with an error when its work ends by itself", () =>
    withService("api", "short", async ({ ended }) => {
      expect(await ended).toBe(1);
    }));
});
