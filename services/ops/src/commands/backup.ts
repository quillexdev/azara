import { defineCommand } from "../command.ts";
import { databaseAdmin } from "../database.ts";
import { backUp, backupFolderOf, backupVariables } from "../jobs/database-backup.ts";

export default defineCommand({
  name: "backup",
  variables: { DATABASE_ADMIN_URL: databaseAdmin.DATABASE_ADMIN_URL, ...backupVariables },
  run: async ({ env, database, signal }) => ({
    passed: true, summary: await backUp(database, { url: env.DATABASE_ADMIN_URL, folder: backupFolderOf(env), signal }),
  }),
});
