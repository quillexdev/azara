import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { afterAll, beforeAll, beforeEach, expect, inject, it } from "vitest";
import { crewOf, holdWorkers, killWorker } from "./control.ts";

let database: TestDatabase;
let env: Parameters<typeof crewOf>[0];
const { signal } = new AbortController();

beforeAll(async () => {
  database = await createTestDatabase(inject("postgresPort"));
  env = { DATABASE_ADMIN_URL: database.urls.admin, APP_DB_PASSWORD: "", ATTESTER_DB_PASSWORD: "", MIGRATOR_DB_PASSWORD: "" };
});
afterAll(async () => {
  await database.drop();
});

/** What the publishers do, in the order in which they get to work and end. */
let diary: string[];
const stop = new AbortController();
afterAll(() => {
  stop.abort();
});
beforeEach(() => {
  diary = [];
});
/** Works while it holds the lock, as a service does, and writes down when it starts and ends. */
async function publish(name: string): Promise<void> {
  await database.app.withSingleton("publisher", async (mayWork) => {
    diary.push(`${name} works`);
    await new Promise((resolve) => { mayWork.addEventListener("abort", resolve); });
  }, { signal: stop.signal }).catch(() => undefined);
  diary.push(`${name} ended`);
}
const until = async (test: () => boolean | Promise<boolean>) => {
  while (!(await test())) await new Promise((resolve) => setTimeout(resolve, 20));
};
const waiting = async (count: number) => (await crewOf(env, "publisher")).waiting.length === count;

it("kills the one that works, and the one that waits takes over", async () => {
  expect(await crewOf(env, "publisher")).toEqual({ working: null, waiting: [] });
  await expect(killWorker(env, "publisher")).rejects.toThrow("no publisher was working");

  void publish("first");
  await until(() => diary.includes("first works"));
  void publish("second");
  await until(() => waiting(1));
  const { working, waiting: [next] } = await crewOf(env, "publisher");
  // Another service has a lock of its own.
  expect(await crewOf(env, "indexer")).toEqual({ working: null, waiting: [] });

  expect(await killWorker(env, "publisher")).toBe(working);
  await until(() => diary.length === 3);
  expect(diary).toEqual(["first works", expect.any(String), expect.any(String)]);
  expect(diary).toContain("second works");
  expect(await crewOf(env, "publisher")).toEqual({ working: next, waiting: [] });
});

it("lets nobody work until it gives the lock back", async () => {
  const release = await holdWorkers(env, "publisher", signal);
  await until(() => diary.length === 1);
  expect(diary).toEqual(["second ended"]);

  void publish("third");
  await until(() => waiting(1));
  expect(diary).toEqual(["second ended"]);
  await release();
  await until(() => diary.includes("third works"));
});

it("harms nobody when it is told to stop before its turn", async () => {
  await expect(holdWorkers(env, "publisher", AbortSignal.abort(new Error("received SIGTERM")))).rejects.toThrow("received SIGTERM");
  const { working } = await crewOf(env, "publisher");
  expect(working).not.toBeNull();
  expect(diary).toEqual([]);
});
