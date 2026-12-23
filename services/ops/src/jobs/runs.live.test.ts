// The schedule of the regular jobs against a real database.
import { opsRuns } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { pause } from "@azara/shared";
import { asc } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it, vi } from "vitest";
import { COMMIT, log } from "../testing/setup.ts";
import { keepRunning, runOnce } from "./runs.ts";
import type { Job, Schedule } from "./runs.ts";

const HOUR = 3_600_000;
const passed = { passed: true, summary: { block: 7n } };

let database: TestDatabase;
let stop: AbortController;
let running: Promise<void>[];
const alert = vi.fn();

beforeAll(async () => {
  database = await createTestDatabase(inject("postgresPort"));
});
afterAll(async () => {
  await database.drop();
});
beforeEach(async () => {
  await database.app.db.delete(opsRuns);
  alert.mockClear();
  stop = new AbortController();
  running = [];
});
const stopAll = async () => {
  stop.abort(new Error("stopped"));
  await Promise.all(running);
};
afterEach(stopAll);

const start = (job: Partial<Job> & Pick<Job, "run">, schedule: Schedule) => {
  running.push(keepRunning({ db: database.app.db, commit: COMMIT, log, alert }, { name: "drift-check", limitMs: 5_000, ...job }, schedule, stop.signal));
};
const runs = async (command = "drift-check") =>
  (await database.app.db.select().from(opsRuns).orderBy(asc(opsRuns.id))).filter((run) => run.command === command);
const untilRuns = (count: number, command?: string) => vi.waitFor(async () => {
  expect((await runs(command)).length).toBeGreaterThanOrEqual(count);
}, 5_000);

it("runs a job when it is due, and writes down what it found", async () => {
  const run = vi.fn(() => Promise.resolve(passed));
  start({ run }, { everyMs: 50, retryMs: HOUR });
  await untilRuns(3);
  await stopAll();
  const rows = await runs();
  expect(rows).toHaveLength(run.mock.calls.length);
  expect(rows[0]).toMatchObject({ command: "drift-check", commit: COMMIT, passed: true, summary: { block: "7" } });
  expect(rows[0]?.finishedAt).not.toBeNull();
});

it("does not repeat a job after a restart that is not due yet", async () => {
  await database.app.db.insert(opsRuns).values({ command: "drift-check", commit: "another version", passed: true, startedAt: new Date(Date.now() - HOUR / 2) });
  const run = vi.fn(() => Promise.resolve(passed));
  start({ run }, { everyMs: HOUR, retryMs: 10 });
  await pause(300, stop.signal);
  expect(run).not.toHaveBeenCalled();
  await stopAll();
  // An hour later it is.
  await database.app.db.update(opsRuns).set({ startedAt: new Date(Date.now() - HOUR) });
  stop = new AbortController();
  start({ run }, { everyMs: HOUR, retryMs: 10 });
  await untilRuns(2);
  expect(run).toHaveBeenCalledTimes(1);
});

it("keeps every other job going when one throws, and tries that one again", async () => {
  start({ name: "backup", run: () => Promise.reject(new Error("no space at postgres://user:secret@host/azara")) }, { everyMs: 20, retryMs: 60 });
  start({ run: () => Promise.resolve(passed) }, { everyMs: 20, retryMs: 60 });
  await Promise.all([untilRuns(2, "backup"), untilRuns(3)]);
  await stopAll();
  const failed = await runs("backup");
  expect(failed[0]).toMatchObject({ passed: false, summary: { error: "no space at postgres://…@host/azara" } });
  // The first time may have been a moment without a connection.
  expect(alert).toHaveBeenCalledTimes(failed.length - 1);
  expect(alert).toHaveBeenCalledWith("TASK_FAILING", 'the job "backup" broke off more than once in a row', { job: "backup", reason: "no space at postgres://…@host/azara" });
  const [first, second] = failed.map(({ startedAt }) => startedAt.getTime());
  expect((second ?? 0) - (first ?? 0)).toBeGreaterThanOrEqual(60);
});

it("says that a job broke off more than once in a row only when it did, and not after a run that found something", async () => {
  const found = { passed: false, summary: { differences: ["one"] } };
  const run = vi.fn<Job["run"]>(() => Promise.resolve(passed))
    .mockResolvedValueOnce(found)
    .mockRejectedValueOnce(new Error("broke off once"))
    .mockRejectedValueOnce(new Error("broke off twice"))
    .mockResolvedValueOnce(found)
    .mockRejectedValueOnce(new Error("broke off once more"));
  start({ run }, { everyMs: 20, retryMs: 20 });
  await untilRuns(6);
  await stopAll();
  expect((await runs()).map((row) => row.passed).slice(0, 6)).toEqual([false, false, false, false, false, true]);
  expect(alert.mock.calls).toEqual([["TASK_FAILING", 'the job "drift-check" broke off more than once in a row', { job: "drift-check", reason: "broke off twice" }]]);
});

it("ends a run that takes too long, and says so at once when that matters", async () => {
  start({ limitMs: 50, alarm: { code: "BACKUP_FAILED", message: "there is no copy" }, run: async (signal) => {
    await pause(HOUR, signal);
    signal.throwIfAborted();
    return passed;
  } }, { everyMs: HOUR, retryMs: HOUR });
  await untilRuns(1);
  expect((await runs())[0]).toMatchObject({ passed: false });
  expect(alert.mock.calls).toEqual([["BACKUP_FAILED", "there is no copy", { job: "drift-check", reason: expect.stringContaining("timeout") as string }]]);
});

it("does not count a run that somebody has stopped, or that had nothing to do", async () => {
  const begun = vi.fn();
  start({ alarm: { code: "BACKUP_FAILED", message: "there is no copy" }, run: async (signal) => {
    begun();
    await pause(HOUR, signal);
    signal.throwIfAborted();
    return passed;
  } }, { everyMs: HOUR, retryMs: HOUR });
  const idle = vi.fn(() => Promise.resolve(null));
  start({ name: "recompute-audit", run: idle }, { everyMs: 20, retryMs: 20 });
  await vi.waitFor(() => {
    expect(begun).toHaveBeenCalledTimes(1);
    expect(idle.mock.calls.length).toBeGreaterThan(2);
  });
  await stopAll();
  expect(await runs()).toEqual([]);
  expect(await runs("recompute-audit")).toEqual([]);
  expect(alert).not.toHaveBeenCalled();
  await expect(runOnce({ name: "recompute-audit", limitMs: 1, run: idle }, new AbortController().signal)).rejects.toThrow("there is nothing to look at yet");
});
