// What all commands have in common: checked variables, a log, the database, a clean stop,
// and a row in `ops_runs` that says how it went. See docs/11 section 4.
import type { AppEnv } from "@azara/chain/config";
import { openDatabase, SCHEMA_VERSION, schemaVersion } from "@azara/db";
import type { Database } from "@azara/db";
import { opsRuns } from "@azara/db/schema";
import { toJson } from "@azara/protocol";
import { censor, createLogger, readEnv } from "@azara/shared";
import type { Logger } from "@azara/shared";
import { eq } from "drizzle-orm";
import { z } from "zod";

const STOP_WITHIN_MS = 25_000;

/** What a command found out. It ends up in the log and in the database, so it holds no secrets. */
export type Outcome = { passed: boolean; summary: Record<string, unknown> };

/** Gets the words after the name of the command, and answers whether it succeeded. */
export type Command = (args: readonly string[]) => Promise<boolean>;

const common = {
  APP_ENV: z.enum(["rehearsal", "staging", "production"]),
  APP_COMMIT: z.string().min(7),
  DATABASE_URL: z.string().startsWith("postgres"),
};

export type Run<Env> = {
  env: Env;
  args: readonly string[];
  database: Database;
  log: Logger;
  /** Fires when the command has to stop. */
  signal: AbortSignal;
};

export type CommandOptions<Shape extends z.ZodRawShape> = {
  name: string;
  variables: Shape;
  /** Where the command may run. Everywhere when it is left out. */
  environments?: readonly AppEnv[];
  /** The command creates the tables anew. A row from before would not survive that. */
  rebuildsDatabase?: boolean;
  run: (run: Run<z.infer<z.ZodObject<typeof common & Shape>>>) => Promise<Outcome>;
};

export function defineCommand<Shape extends z.ZodRawShape>(options: CommandOptions<Shape>): Command {
  const { name, environments } = options;
  return async (args) => {
    const { APP_ENV, APP_COMMIT: commit, DATABASE_URL: url } = readEnv(common);
    const log = createLogger("ops", APP_ENV, commit.slice(0, 7));
    const stop = new AbortController();
    // The same signal can arrive twice, from the shell and from a parent that passes it on.
    // Without a handler, the second one would end the process before it has cleaned up.
    const onSignal = (reason: NodeJS.Signals) => {
      if (stop.signal.aborted) return;
      log.info({ reason, command: name }, "stopping");
      stop.abort(new Error(`received ${reason}`));
      setTimeout(() => process.exit(1), STOP_WITHIN_MS).unref();
    };
    process.on("SIGTERM", onSignal).on("SIGINT", onSignal);
    const database = openDatabase({
      url,
      onConnectionError: (error) => {
        log.warn({ err: error }, "a database connection broke");
      },
    });
    const run = async (): Promise<Outcome> => {
      if (environments !== undefined && !environments.includes(APP_ENV)) {
        throw new Error(`${name} only runs in ${environments.join(" and ")}, and this is ${APP_ENV}`);
      }
      const env = readEnv({ ...common, ...options.variables });
      return await options.run({ env, args, database, log, signal: stop.signal });
    };
    try {
      const startedAt = new Date();
      const command = [name, ...args].join(" ");
      let id: bigint | undefined;
      if (options.rebuildsDatabase !== true) {
        const version = await schemaVersion(database.db);
        if (version < SCHEMA_VERSION) throw new Error(`the database is at version ${version}, this command needs ${SCHEMA_VERSION}`);
        const [row] = await database.db.insert(opsRuns).values({ command, commit, startedAt }).returning({ id: opsRuns.id });
        id = row?.id;
      }
      log.info({ command }, "started");
      const outcome = await run().catch((error: unknown): Outcome => {
        log.error({ err: error, command }, "the command failed");
        return { passed: false, summary: { error: censor(error instanceof Error ? error.message : String(error)) } };
      });
      const { passed } = outcome;
      const summary = JSON.parse(toJson(outcome.summary)) as Outcome["summary"];
      log[passed ? "info" : "error"]({ command, passed, summary }, "finished");
      const finished = { passed, summary, finishedAt: new Date() };
      if (id === undefined) await database.db.insert(opsRuns).values({ command, commit, startedAt, ...finished });
      else await database.db.update(opsRuns).set(finished).where(eq(opsRuns.id, id));
      return passed;
    } finally {
      await database.close();
      process.off("SIGTERM", onSignal).off("SIGINT", onSignal);
    }
  };
}
