import { readSetting } from "@azara/db";
import { opsRuns } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { desc } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { z } from "zod";
import { defineCommand } from "./command.ts";
import type { Outcome } from "./command.ts";
import notice from "./commands/notice.ts";
import rehearsalReset from "./commands/rehearsal-reset.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const { signal } = new AbortController();
let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase(inject("postgresPort"));
  vi.stubEnv("APP_ENV", "staging");
  vi.stubEnv("APP_COMMIT", COMMIT);
  vi.stubEnv("DATABASE_URL", database.urls.app);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await database.drop();
});

const lastRun = async () => (await database.app.db.select().from(opsRuns).orderBy(desc(opsRuns.id)).limit(1))[0];
const toy = (run: () => Promise<Outcome>, change = {}) => defineCommand({ name: "toy", variables: {}, run, ...change });

describe("every command", () => {
  it("is recorded when it starts, and with its result when it ends", async () => {
    let atWork: Awaited<ReturnType<typeof lastRun>>;
    const command = toy(async () => {
      atWork = await lastRun();
      return { passed: true, summary: { paid: 5n } };
    });
    expect(await command(["one", "two"], signal)).toBe(true);
    expect(atWork).toMatchObject({ command: "toy one two", commit: COMMIT, passed: null, finishedAt: null });
    expect(await lastRun()).toMatchObject({ id: atWork?.id, passed: true, summary: { paid: "5" }, finishedAt: expect.any(Date) as Date });
  });

  it("fails when it says so, and when it throws", async () => {
    expect(await toy(() => Promise.resolve({ passed: false, summary: { missing: 1 } }))([], signal)).toBe(false);
    expect(await lastRun()).toMatchObject({ passed: false, summary: { missing: 1 } });

    expect(await toy(() => Promise.reject(new Error("no answer from https://me:password@rpc.example/v2/key")))([], signal)).toBe(false);
    expect(await lastRun()).toMatchObject({ passed: false, summary: { error: "no answer from https://…@rpc.example/…" } });
  });

  it("names the variables that it needs and doesn't have", async () => {
    const run = vi.fn();
    const command = defineCommand({ name: "toy", variables: { TOY_KEY: z.string(), TOY_URL: z.url() }, run });
    vi.stubEnv("TOY_URL", "not a URL");
    expect(await command([], signal)).toBe(false);
    expect(run).not.toHaveBeenCalled();
    const error = (await lastRun())?.summary.error;
    expect(error).toContain("TOY_KEY is missing. TOY_URL is not valid");
    expect(error).not.toContain("not a URL");
  });

  it("refuses to run in the wrong environment", async () => {
    const run = vi.fn();
    expect(await toy(run, { environments: ["rehearsal"] })([], signal)).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(await lastRun()).toMatchObject({ summary: { error: "toy only runs in rehearsal, and this is staging" } });
  });

  it("doesn't begin when it was told to stop before that", async () => {
    const run = vi.fn();
    expect(await toy(run)([], AbortSignal.abort(new Error("received SIGTERM")))).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(await lastRun()).toMatchObject({ passed: false, summary: { error: "received SIGTERM" } });
  });

  it("never empties the database of another environment", async () => {
    vi.stubEnv("DATABASE_ADMIN_URL", database.urls.admin);
    expect(await rehearsalReset([], signal)).toBe(false);
    expect(await lastRun()).toMatchObject({ command: "rehearsal-reset", summary: { error: "rehearsal-reset only runs in rehearsal, and this is staging" } });
    expect(await database.app.db.$count(opsRuns)).toBeGreaterThan(1);
  });

  it("can put a notice on the website and take it away again", async () => {
    const shown = () => readSetting(database.app.db, "notice");
    expect(await notice(["Claims", "are", "open", "again."], signal)).toBe(true);
    expect(await shown()).toEqual({ text: "Claims are open again.", since: expect.any(Number) as number });
    expect(await notice([], signal)).toBe(false);
    expect(await notice(["--remove"], signal)).toBe(false);
    expect(await notice(["x".repeat(601)], signal)).toBe(false);
    expect((await shown())?.text).toBe("Claims are open again.");
    expect(await notice(["--clear"], signal)).toBe(true);
    expect(await shown()).toBeNull();
  });

  it("is recorded only at the end when it creates the tables anew", async () => {
    const before = await lastRun();
    let atWork: Awaited<ReturnType<typeof lastRun>>;
    const command = toy(async () => {
      atWork = await lastRun();
      return { passed: true, summary: {} };
    }, { rebuildsDatabase: true });
    expect(await command([], signal)).toBe(true);
    expect(atWork?.id).toBe(before?.id);
    expect(await lastRun()).toMatchObject({ command: "toy", passed: true });
    expect((await lastRun())?.id).not.toBe(before?.id);
  });
});
