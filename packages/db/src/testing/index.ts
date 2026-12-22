// A real Postgres for tests. `startPostgres` runs once per test run, and every test file
// gets a fresh, migrated database from `createTestDatabase`.
import { execFileSync, spawnSync } from "node:child_process";
import { chownSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { freePort } from "@azara/chain/testing/ports";
import pg from "pg";
import { openDatabase } from "../client.ts";
import type { Database } from "../client.ts";
import { migrate } from "../migrate.ts";
import { prepareRoles } from "../roles.ts";

declare module "vitest" {
  export interface ProvidedContext {
    postgresPort: number;
  }
}

const PASSWORDS = { app: "app", attester: "attester", migrator: "migrator" };
const TEMPLATE = "azara_template";

function urlFor(port: number, user: string, password: string, database: string): string {
  return `postgres://${user}:${password}@127.0.0.1:${port}/${database}`;
}

/** Starts a throwaway server and prepares a migrated template database in it. */
export async function startPostgres(): Promise<{ port: number; stop: () => void }> {
  const versions = readdirSync("/usr/lib/postgresql").sort((a, b) => Number(b) - Number(a));
  const bin = path.join("/usr/lib/postgresql", versions[0] ?? "", "bin");
  const directory = mkdtempSync(path.join(tmpdir(), "azara-pg-"));
  const port = await freePort();
  // Postgres refuses to run as root, which is what containers usually are.
  const isRoot = process.getuid?.() === 0;
  const uid = isRoot ? Number(execFileSync("id", ["-u", "postgres"], { encoding: "utf8" })) : undefined;
  if (uid !== undefined) chownSync(directory, uid, uid);
  const run = (command: string, args: string[]) => {
    const { status, stderr, stdout } = spawnSync(path.join(bin, command), args, {
      cwd: directory, encoding: "utf8", ...(uid === undefined ? {} : { uid }),
    });
    if (status !== 0) throw new Error(`${command} failed: ${stderr}${stdout}`);
  };
  const data = path.join(directory, "data");
  run("initdb", ["--pgdata", data, "--username", "postgres", "--auth", "trust", "--no-sync", "--encoding", "UTF8", "--locale", "C.UTF-8"]);
  const settings = `-p ${port} -k ${directory} -c listen_addresses=127.0.0.1 -c fsync=off -c max_connections=200`;
  run("pg_ctl", ["start", "--wait", "--pgdata", data, "--log", path.join(directory, "log"), "--options", settings]);
  const stop = () => {
    run("pg_ctl", ["stop", "--pgdata", data, "--mode", "immediate"]);
    rmSync(directory, { recursive: true, force: true });
  };
  try {
    await asAdmin(port, `create database ${TEMPLATE}`);
    await prepareRoles(urlFor(port, "postgres", "", TEMPLATE), PASSWORDS);
    await migrate(urlFor(port, "azara_migrator", PASSWORDS.migrator, TEMPLATE));
  } catch (error) {
    stop();
    throw error;
  }
  return { port, stop };
}

async function asAdmin(port: number, statement: string): Promise<void> {
  const client = new pg.Client({ connectionString: urlFor(port, "postgres", "", "postgres") });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

export type TestDatabase = {
  app: Database;
  attester: Database;
  urls: { admin: string; app: string; attester: string; migrator: string };
  drop: () => Promise<void>;
};

let created = 0;

/** A new database with every migration applied, opened as both service roles. */
export async function createTestDatabase(port: number): Promise<TestDatabase> {
  const name = `test_${process.pid}_${created++}`;
  await asAdmin(port, `create database ${name} template ${TEMPLATE}`);
  await asAdmin(port, `grant connect on database ${name} to azara_app, azara_attester, azara_migrator`);
  const urls = {
    admin: urlFor(port, "postgres", "", name),
    app: urlFor(port, "azara_app", PASSWORDS.app, name),
    attester: urlFor(port, "azara_attester", PASSWORDS.attester, name),
    migrator: urlFor(port, "azara_migrator", PASSWORDS.migrator, name),
  };
  const app = openDatabase({ url: urls.app });
  const attester = openDatabase({ url: urls.attester, schema: "attester" });
  return {
    app,
    attester,
    urls,
    drop: async () => {
      await Promise.all([app.close(), attester.close()]);
      await asAdmin(port, `drop database ${name} with (force)`);
    },
  };
}
