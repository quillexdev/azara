// Runs once per environment, before the first service starts. Running it again gives the
// roles the passwords from the variables and applies new migrations.
import { defineCommand } from "../command.ts";
import { databaseAdmin, migrateDatabase, prepareDatabase } from "../database.ts";

export default defineCommand({
  name: "database-setup",
  variables: databaseAdmin,
  rebuildsDatabase: true,
  run: async ({ env }) => {
    await prepareDatabase(env);
    return { passed: true, summary: { migrations: await migrateDatabase(env) } };
  },
});
