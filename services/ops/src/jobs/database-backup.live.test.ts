// Copies of the database and the way back. `restore` locks the roles of a whole server, so this
// test has a server of its own.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase, readSetting, writeSetting } from "@azara/db";
import { attesterHeartbeats, launchSteps, opsRuns, settings } from "@azara/db/schema";
import { createTestDatabase, startPostgres } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { COMMIT } from "../testing/setup.ts";
import { backUp, backupFolderOf, checkBackup, createBackupJob, listBackups, makeRoom } from "./database-backup.ts";

const MAIN = fileURLToPath(new URL("../main.ts", import.meta.url));
const { signal } = new AbortController();

let postgres: Awaited<ReturnType<typeof startPostgres>>;
let database: TestDatabase;
let folder: string;

beforeAll(async () => {
  postgres = await startPostgres();
  database = await createTestDatabase(postgres.port);
});
afterAll(async () => {
  await database.drop();
  postgres.stop();
});
beforeEach(async () => {
  folder = mkdtempSync(path.join(tmpdir(), "azara-backup-test-"));
  await database.app.db.delete(settings);
  await writeSetting(database.app.db, "site_open", { open: true });
  return () => {
    rmSync(folder, { recursive: true, force: true });
  };
});

const options = () => ({ url: database.urls.admin, folder, signal });
const copy = async () => (await backUp(database.app, options())).file;
const older = (day: number) => `azara-2020010${day}T000000Z.dump`;

describe("a copy of the database", () => {
  it("can be read back, and is alone in its folder", async () => {
    const { file, bytes, tables, kept } = await backUp(database.app, options());
    expect(file).toMatch(/^azara-\d{8}T\d{6}Z\.dump$/);
    expect(readdirSync(folder)).toEqual([file]);
    expect(bytes).toBeGreaterThan(1_000);
    expect(tables).toBeGreaterThan(20); // the attester's own among them
    expect(kept).toBe(1);
    expect(await checkBackup(path.join(folder, file), options())).toEqual({ tables });
  });

  it("takes the place of the oldest one after a week, and of leftovers", async () => {
    for (let day = 1; day <= 8; day++) writeFileSync(path.join(folder, older(day)), "");
    writeFileSync(path.join(folder, `${older(9)}.part`), "killed in the middle");
    writeFileSync(path.join(folder, "notes.txt"), "not ours");
    const { file, kept } = await backUp(database.app, options());
    expect(kept).toBe(7);
    expect(await listBackups(folder)).toEqual([...[3, 4, 5, 6, 7, 8].map(older), file]);
    expect(readdirSync(folder)).toContain("notes.txt");
    expect(readdirSync(folder)).toHaveLength(8);
  });

  it("takes the place of as many as it needs on a volume that is full", async () => {
    const fill = async (sizes: number[], volume: number) => {
      sizes.forEach((size, i) => { writeFileSync(path.join(folder, older(i + 1)), Buffer.alloc(size)); });
      const readFree = async () => volume - (await listBackups(folder)).reduce((sum, name) => sum + readFileSync(path.join(folder, name)).length, 0);
      await makeRoom(folder, readFree);
      return await listBackups(folder);
    };
    expect(await fill([], 0)).toEqual([]);
    expect(await fill([10, 10, 20], 70)).toEqual([1, 2, 3].map(older));
    expect(await fill([10, 10, 20], 60)).toEqual([2, 3].map(older));
    expect(await fill([10, 10, 20], 21)).toEqual([older(3)]);
  });

  it("does not count when it is damaged", async () => {
    const file = path.join(folder, await copy());
    const good = readFileSync(file);
    // From nothing at all to a single byte that is missing.
    for (const length of [0, 100, Math.floor(good.length / 2), good.length - 1]) {
      writeFileSync(file, good.subarray(0, length));
      await expect(checkBackup(file, options()), `${length} of ${good.length} bytes`).rejects.toThrow("pg_restore ended with 1");
    }
  });

  it("leaves the others alone when it can't be made", async () => {
    writeFileSync(path.join(folder, older(1)), "");
    const url = database.urls.admin.replace(/[^/]+$/, "missing");
    const { alarm, run } = createBackupJob(database.app, { url, folder });
    await expect(run(signal)).rejects.toThrow(/pg_dump ended with 1: .*database "missing" does not exist/);
    expect(alarm?.code).toBe("BACKUP_FAILED");
    expect(readdirSync(folder)).toEqual([older(1)]);
  });
});

it("lies on the volume, except in the rehearsal", () => {
  expect(backupFolderOf({ APP_ENV: "production" })).toBe("/backups");
  expect(backupFolderOf({ APP_ENV: "staging", BACKUP_DIR: "" })).toBe("/backups");
  expect(backupFolderOf({ APP_ENV: "staging", BACKUP_DIR: "/elsewhere" })).toBe("/elsewhere");
  expect(backupFolderOf({ APP_ENV: "rehearsal" })).toBe(path.join(tmpdir(), "azara-backups"));
});

describe("the way back", () => {
  const passwords = { APP_DB_PASSWORD: "a password of the app", ATTESTER_DB_PASSWORD: "a password of the attester", MIGRATOR_DB_PASSWORD: "a password of the migrator" };

  /** As an agent does it: with a command of its own. */
  const restore = (which: string) => {
    const { status, stdout } = spawnSync(process.execPath, [MAIN, "restore", which], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME, APP_ENV: "rehearsal", APP_COMMIT: COMMIT, BACKUP_DIR: folder, DATABASE_URL: database.urls.app,
        DATABASE_ADMIN_URL: database.urls.admin, ...passwords,
      },
    });
    return { code: status, output: stdout };
  };

  it("brings everything back as it was, and lets the services in again", async () => {
    const { app: { db }, attester } = database;
    await db.insert(launchSteps).values({ id: "M5", state: "done", detail: { message: "Three payouts were claimed." } });
    const [run] = await db.insert(opsRuns).values({ command: "canary", commit: COMMIT, passed: true }).returning();
    await attester.db.insert(attesterHeartbeats).values({ service: "attester", version: COMMIT, detail: { state: "working" } });
    const file = await copy();

    // Everything after the copy is lost, and so is whatever somebody has broken.
    await writeSetting(db, "site_open", { open: false });
    await db.delete(launchSteps);
    await attester.db.delete(attesterHeartbeats);
    await db.insert(opsRuns).values({ command: "after the copy", commit: COMMIT });

    const { code, output } = restore("latest");
    expect(code, output).toBe(0);
    for (const secret of Object.values(passwords)) expect(output).not.toContain(secret);

    // The old connections were cut, as those of the services are.
    const [again, attesterAgain] = [openDatabase({ url: database.urls.app }), openDatabase({ url: database.urls.attester, schema: "attester" })];
    try {
      expect(await readSetting(again.db, "site_open")).toEqual({ open: true });
      expect(await again.db.select().from(launchSteps)).toMatchObject([{ id: "M5", state: "done", detail: { message: "Three payouts were claimed." } }]);
      expect(await attesterAgain.db.select().from(attesterHeartbeats)).toMatchObject([{ service: "attester", version: COMMIT }]);
      const runs = await again.db.select().from(opsRuns).orderBy(opsRuns.id);
      expect(runs).toMatchObject([{ id: run?.id, command: "canary" }, { command: "restore latest", passed: true, summary: { copy: file, migrations: [] } }]);
      // The services can write as before, each only in its own place.
      await writeSetting(again.db, "site_open", { open: false });
      await attesterAgain.db.update(attesterHeartbeats).set({ version: "next" }).where(eq(attesterHeartbeats.service, "attester"));
      await expect(again.db.insert(attesterHeartbeats).values({ service: "x", version: "", detail: { state: "working" } })).rejects.toThrow();
      await expect(attesterAgain.db.delete(settings)).rejects.toThrow();
    } finally {
      await Promise.all([again.close(), attesterAgain.close()]);
    }

    // The next migration has to find tables that belong to the migrator.
    const admin = new pg.Client({ connectionString: database.urls.admin });
    await admin.connect();
    const { rows } = await admin.query<{ owner: string }>("select distinct tableowner as owner from pg_tables where schemaname in ('public', 'attester')").finally(() => admin.end());
    expect(rows).toEqual([{ owner: "azara_migrator" }]);
  });

  it("does not begin without a copy that is whole", async () => {
    const file = await copy();
    const none = restore(older(1));
    expect(none.code).toBe(1);
    expect(none.output).toContain(`say which copy, or \\"latest\\". There are: ${file}`);
    writeFileSync(path.join(folder, file), readFileSync(path.join(folder, file)).subarray(0, 5_000));
    expect(restore("latest").code).toBe(1);
    expect(existsSync(path.join(folder, file))).toBe(true);
    const still = openDatabase({ url: database.urls.app });
    expect(await readSetting(still.db, "site_open").finally(() => still.close())).toEqual({ open: true });
  });
});
