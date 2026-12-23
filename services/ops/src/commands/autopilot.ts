// The autopilot is a service, so it never returns. See src/autopilot.
import { createLogger, readEnv } from "@azara/shared";
import { z } from "zod";
import { startAutopilot } from "../autopilot/index.ts";
import type { Command } from "../command.ts";
import { databaseAdmin, ensureDatabase } from "../database.ts";

const variables = { APP_ENV: z.string(), APP_COMMIT: z.string(), ...databaseAdmin };

/** Brings the database up to date first. Every other service waits for that, and none of them could do it. */
const autopilot: Command = async () => {
  const env = readEnv(variables);
  const migrations = await ensureDatabase(env);
  createLogger("ops", env.APP_ENV, env.APP_COMMIT.slice(0, 7)).info({ migrations }, "the database is up to date");
  return await startAutopilot();
};

export default autopilot;
