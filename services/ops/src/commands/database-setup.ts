// Runs once per environment, before the first service starts. Running it again gives the
// roles the passwords from the variables and applies new migrations.
import { defineCommand } from "../command.ts";
import { databaseAdmin, setUpDatabase } from "../database.ts";

export default defineCommand({
  name: "database-setup",
  variables: databaseAdmin,
  rebuildsDatabase: true,
  run: async ({ env }) => ({ passed: true, summary: { migrations: await setUpDatabase(env) } }),
});
