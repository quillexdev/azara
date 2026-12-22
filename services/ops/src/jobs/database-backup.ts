// A copy of the whole database every day, on the volume of `ops`. A copy counts only after it was
// read back completely. `restore` brings one back, see docs/12 test F6.
import { execFile } from "node:child_process";
import { mkdir, readdir, rename, rm, stat, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { AppEnv } from "@azara/chain/config";
import type { Database } from "@azara/db";
import { z } from "zod";
import type { Job } from "./runs.ts";

const KEPT = 7;
/** For example `azara-20260102T030405Z.dump`, so that sorting by name sorts by time. */
const NAME = /^azara-\d{8}T\d{6}Z\.dump$/;
const UNFINISHED = ".part";
/** How much larger than the newest copy the next one may be. */
const GROWTH = 1.5;
const OUTPUT_BYTES = 1 << 26;

export const backupVariables = { BACKUP_DIR: z.string().optional() };

/** Where the copies are: on the volume of `ops`. The rehearsal has none, and nothing that it needs to keep. */
export function backupFolderOf({ APP_ENV: appEnv, BACKUP_DIR: folder }: { APP_ENV: AppEnv; BACKUP_DIR?: string | undefined }): string {
  if (folder !== undefined && folder !== "") return folder;
  return appEnv === "rehearsal" ? path.join(tmpdir(), "azara-backups") : "/backups";
}

export type BackupOptions = {
  /** Has to belong to a role that may read every table, which none of the services can. */
  url: string;
  folder: string;
  signal: AbortSignal;
};

/** Runs a Postgres tool. The password travels in its environment, because anybody can read arguments. */
export async function runPostgres(tool: "pg_dump" | "pg_restore", args: readonly string[], { url, signal }: Pick<BackupOptions, "url" | "signal">): Promise<string> {
  const { hostname, port, username, password, pathname } = new URL(url);
  const env = {
    PATH: process.env.PATH ?? "", PGHOST: decodeURIComponent(hostname), PGPORT: port || "5432", PGUSER: decodeURIComponent(username),
    PGPASSWORD: decodeURIComponent(password), PGDATABASE: decodeURIComponent(pathname.slice(1)), PGCONNECT_TIMEOUT: "10",
  };
  try {
    const { stdout } = await promisify(execFile)(tool, [...args], { env, signal, encoding: "utf8", maxBuffer: OUTPUT_BYTES });
    return stdout;
  } catch (error) {
    signal.throwIfAborted();
    const { code, stderr } = error as { code?: unknown; stderr?: string };
    throw new Error(`${tool} ended with ${String(code)}: ${(stderr ?? "").trim().split("\n").slice(-3).join(" ").slice(0, 500)}`, { cause: error });
  }
}

/** The finished copies in the folder, oldest first. */
export async function listBackups(folder: string): Promise<string[]> {
  return (await readdir(folder)).filter((name) => NAME.test(name)).sort();
}

/** Reads a copy from its first to its last byte, and says how many tables have their data in it. */
export async function checkBackup(file: string, options: Pick<BackupOptions, "url" | "signal">): Promise<{ tables: number }> {
  await runPostgres("pg_restore", ["--file=/dev/null", file], options);
  const contents = await runPostgres("pg_restore", ["--list", file], options);
  const tables = contents.split("\n").filter((line) => line.includes(" TABLE DATA ")).length;
  if (tables === 0) throw new Error(`${path.basename(file)} holds no data`);
  return { tables };
}

async function readFreeSpace(folder: string): Promise<number> {
  const { bavail, bsize } = await statfs(folder);
  return bavail * bsize;
}

/** On a full volume, the oldest copies go before the next one is written. The newest always stays. */
export async function makeRoom(folder: string, readFree = readFreeSpace): Promise<void> {
  const copies = await listBackups(folder);
  const newest = copies.pop();
  if (newest === undefined) return;
  const { size } = await stat(path.join(folder, newest));
  for (const oldest of copies) {
    if ((await readFree(folder)) >= GROWTH * size) return;
    await rm(path.join(folder, oldest));
  }
}

export type Backup = { file: string; bytes: number; tables: number; kept: number };

/** Writes a copy, reads it back, and only then removes the oldest ones. */
export async function backUp(database: Pick<Database, "withSingleton">, options: BackupOptions): Promise<Backup> {
  // Two at once would take each other's unfinished files for leftovers.
  return await database.withSingleton("backup", (signal) => writeBackup({ ...options, signal }), { signal: options.signal });
}

async function writeBackup(options: BackupOptions): Promise<Backup> {
  const { folder } = options;
  await mkdir(folder, { recursive: true });
  // What a process left behind that was killed while it wrote.
  for (const name of await readdir(folder)) if (name.endsWith(UNFINISHED)) await rm(path.join(folder, name));
  await makeRoom(folder);
  const name = `azara-${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}.dump`;
  const file = path.join(folder, name);
  const part = `${file}${UNFINISHED}`;
  try {
    await runPostgres("pg_dump", ["--format=custom", `--file=${part}`], options);
    const { tables } = await checkBackup(part, options);
    await rename(part, file);
    const copies = await listBackups(folder);
    const old = copies.slice(0, Math.max(0, copies.length - KEPT));
    for (const oldest of old) await rm(path.join(folder, oldest));
    return { file: name, bytes: (await stat(file)).size, tables, kept: copies.length - old.length };
  } catch (error) {
    await rm(part, { force: true });
    throw error;
  }
}

export function createBackupJob(database: Pick<Database, "withSingleton">, { url, folder }: Pick<BackupOptions, "url" | "folder">): Job {
  return {
    name: "backup", limitMs: 40 * 60_000,
    run: async (signal) => ({ passed: true, summary: await backUp(database, { url, folder, signal }) }),
    alarm: { code: "BACKUP_FAILED", message: "the daily copy of the database could not be made" },
  };
}
