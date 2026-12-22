// What a step makes of the suites that it runs.
import { opsRuns } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { afterAll, beforeAll, beforeEach, expect, inject, it } from "vitest";
import { COMMIT } from "../testing/setup.ts";
import { runSuites } from "./suites.ts";

const LONG_AGO = new Date(0);
const commands = ["acceptance chain", "acceptance web", "canary"];

let database: TestDatabase;
/** What a command leaves in `ops_runs`. One without an entry breaks off before it can write anything. */
let results: Record<string, { passed: boolean; summary: Record<string, unknown> }>;
let ran: string[];

beforeAll(async () => {
  database = await createTestDatabase(inject("postgresPort"));
});
afterAll(async () => {
  await database.drop();
});
beforeEach(async () => {
  await database.app.db.delete(opsRuns);
  results = Object.fromEntries(commands.map((command) => [command, { passed: true, summary: {} }]));
  ran = [];
});

const play = async (since = LONG_AGO, signal = new AbortController().signal) => {
  const { db } = database.app;
  const run = async (words: readonly string[]) => {
    const command = words.join(" ");
    ran.push(command);
    const result = results[command];
    if (result !== undefined) await db.insert(opsRuns).values({ command, commit: COMMIT, ...result });
    return result?.passed === true;
  };
  await runSuites({ db, commit: COMMIT } as Parameters<typeof runSuites>[0], { detail: {}, note: () => Promise.resolve() }, { commands, since, tools: { run }, signal });
};

it("runs every suite once, and none again that has passed", async () => {
  await play();
  expect(ran).toEqual(commands);
  await play();
  expect(ran).toEqual(commands);
  await play(new Date(Date.now() + 1_000));
  expect(ran).toEqual([...commands, ...commands]);
});

it("lets every suite have its turn, and then says which scenarios failed", async () => {
  const scenarios = [{ id: "C1", result: "passed" }, { id: "C7", result: "failed" }, { id: "C9", result: "failed" }, { id: "C10", result: "skipped" }];
  results["acceptance chain"] = { passed: false, summary: { scenarios } };
  results["acceptance web"] = { passed: false, summary: { error: "the browser did not start" } };
  delete results.canary;
  await expect(play()).rejects.toThrow("acceptance chain failed in C7, C9. acceptance web failed: the browser did not start. canary failed without a result.");
  expect(ran).toEqual(commands);

  // Only what is still missing has to run again.
  results = Object.fromEntries(commands.map((command) => [command, { passed: true, summary: {} }]));
  results["acceptance chain"] = { passed: false, summary: { scenarios } };
  ran = [];
  await expect(play()).rejects.toThrow("acceptance chain failed in C7, C9.");
  expect(ran).toEqual(commands);
  ran = [];
  await expect(play()).rejects.toThrow("acceptance chain failed in C7, C9.");
  expect(ran).toEqual(["acceptance chain"]);
});

it("does not take the result of another version for its own", async () => {
  for (const command of commands) {
    await database.app.db.insert(opsRuns).values({ command, commit: "fedcba9876543210fedcba9876543210fedcba98", passed: true });
  }
  await play();
  expect(ran).toEqual(commands);
});
