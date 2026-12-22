// Replaces the whole database with a copy that `backup` has made. The word after the name says
// which one, or `latest`. The services read everything that has happened since then from the
// chain again. See docs/12 test F6.
//
// It ends every other process that uses the database, the autopilot too. On Railway it therefore
// has to be the command of a deployment of its own, see services/ops/README.md.
import path from "node:path";
import { pause } from "@azara/shared";
import { defineCommand } from "../command.ts";
import { databaseAdmin, emptyDatabase, lockServices, migrateDatabase, prepareDatabase } from "../database.ts";
import { backupFolderOf, backupVariables, checkBackup, listBackups, runPostgres } from "../jobs/database-backup.ts";

/** Without its database a service ends within 25 seconds. After this long, none can write what it remembers. */
const OLD_ONES_GONE_MS = 30_000;

export default defineCommand({
  name: "restore",
  variables: { ...databaseAdmin, ...backupVariables },
  rebuildsDatabase: true,
  run: async ({ env, args: [wanted], log, signal }) => {
    const folder = backupFolderOf(env);
    const copies = await listBackups(folder);
    const name = wanted === "latest" ? copies.at(-1) : copies.find((copy) => copy === wanted);
    if (name === undefined) throw new Error(`say which copy, or "latest". There are: ${copies.join(", ") || "none"}`);
    const file = path.join(folder, name);
    const options = { url: env.DATABASE_ADMIN_URL, signal };
    // Nothing is touched before it is certain that the copy can be read to its end.
    const { tables } = await checkBackup(file, options);

    const startedAt = Date.now();
    await prepareDatabase(env); // a new server has no roles yet
    await lockServices(env, true);
    try {
      await emptyDatabase(env);
      const database = decodeURIComponent(new URL(env.DATABASE_ADMIN_URL).pathname.slice(1));
      await runPostgres("pg_restore", ["--single-transaction", `--dbname=${database}`, file], options);
      const migrations = await migrateDatabase(env); // for a copy from an older version
      log.info({ copy: name, migrations }, "the copy is in place");
      await pause(Math.max(0, startedAt + OLD_ONES_GONE_MS - Date.now()), signal);
      return { passed: true, summary: { copy: name, tables, migrations, seconds: Math.round((Date.now() - startedAt) / 1_000) } };
    } finally {
      await lockServices(env, false);
    }
  },
});
