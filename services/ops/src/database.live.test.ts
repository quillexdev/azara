// What happens to the database when the autopilot starts.
import { openDatabase, SCHEMA_VERSION, schemaVersion } from "@azara/db";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, inject, it, vi } from "vitest";
import autopilot from "./commands/autopilot.ts";
import { ensureDatabase } from "./database.ts";

const NAME = `empty_${process.pid}`;
const passwords = { APP_DB_PASSWORD: "a password of the app", ATTESTER_DB_PASSWORD: "a password of the attester", MIGRATOR_DB_PASSWORD: "a password of the migrator" };
const inEmpty = (url: string) => url.replace(/[^/]+$/, NAME);

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase(inject("postgresPort"));
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await database.drop();
});

it("brings an empty database up to date, and leaves one alone that is", async () => {
  const admin = openDatabase({ url: database.urls.admin });
  await admin.db.execute(sql.raw(`create database ${NAME}`));
  const empty = openDatabase({ url: inEmpty(database.urls.admin) });
  const env = { DATABASE_ADMIN_URL: inEmpty(database.urls.admin), ...passwords };
  try {
    // What `prepareRoles` does for one database. All tests share the roles themselves, so they exist already.
    await empty.db.execute(sql.raw(`grant create on database ${NAME} to azara_migrator`));
    await empty.db.execute(sql`alter schema public owner to azara_migrator`);
    expect(await schemaVersion(empty.db)).toBe(0);
    expect(await ensureDatabase(env)).toHaveLength(SCHEMA_VERSION);
    expect(await schemaVersion(empty.db)).toBe(SCHEMA_VERSION);
    expect(await ensureDatabase(env)).toEqual([]);
  } finally {
    await empty.close();
    await admin.db.execute(sql.raw(`drop database ${NAME} with (force)`));
    await admin.close();
  }
});

it("ends the autopilot before it does anything else when that fails", async () => {
  for (const [key, value] of Object.entries({ APP_ENV: "staging", APP_COMMIT: "0123456", ...passwords })) vi.stubEnv(key, value);
  vi.stubEnv("DATABASE_ADMIN_URL", "postgres://nobody:very-secret@127.0.0.1:1/azara");
  await expect(autopilot([], new AbortController().signal)).rejects.toThrow(/ECONNREFUSED/);
});
