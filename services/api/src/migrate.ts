// Brings the database up to date. Railway runs this before every deployment of the API, and no
// other service ever changes the schema.
import { migrate } from "@azara/db";
import { createLogger, readEnv } from "@azara/shared";
import { z } from "zod";

const env = readEnv({
  APP_ENV: z.enum(["rehearsal", "staging", "production"]),
  APP_COMMIT: z.string().min(7),
  /** The role that owns the tables. The services themselves can't change them. */
  MIGRATOR_DATABASE_URL: z.string().startsWith("postgres"),
});
const log = createLogger("migrate", env.APP_ENV, env.APP_COMMIT.slice(0, 7));
try {
  const ran = await migrate(env.MIGRATOR_DATABASE_URL);
  log.info({ ran }, ran.length === 0 ? "the database was up to date" : "the database is up to date now");
} catch (error) {
  log.fatal({ err: error }, "the database could not be brought up to date");
  process.exitCode = 1;
}
