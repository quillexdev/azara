// The frame around every service: variables, log, health, database, heartbeat and a
// clean stop. See docs/06 sections 1 and 10.
import { SCHEMA_VERSION, schemaVersion, openDatabase } from "@azara/db";
import type { Database, HeartbeatDetail } from "@azara/db";
import { heartbeats } from "@azara/db/schema";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { Alerts } from "./alerts.ts";
import type { AlertCode } from "./alerts.ts";
import { readEnv } from "./env.ts";
import { startHealthServer } from "./health.ts";
import { createLogger } from "./log.ts";
import type { Logger } from "./log.ts";
import { pause } from "./repeat.ts";

const STOP_WITHIN_MS = 25_000;
const WAIT_FOR_SCHEMA_MS = 5 * 60_000;

const common = {
  APP_ENV: z.enum(["rehearsal", "staging", "production"]),
  APP_COMMIT: z.string().min(7),
  DATABASE_URL: z.string().startsWith("postgres"),
  PORT: z.coerce.number().int().default(8080),
  ALERT_WEBHOOK_URL: z.union([z.literal(""), z.url()]).default(""),
};

export type ServiceName = "api" | "indexer" | "publisher" | "attester" | "ops";

export type Service<Env> = {
  env: Env;
  log: Logger;
  database: Database;
  /** Fires when the service has to stop. */
  signal: AbortSignal;
  /** Changes what the next heartbeat says. */
  report: (detail: Partial<HeartbeatDetail>) => void;
  alert: (code: AlertCode, message: string, context?: Record<string, unknown>) => void;
};

export type ServiceOptions<Shape extends z.ZodRawShape, Prepared> = {
  name: ServiceName;
  variables: Shape;
  schema?: "public" | "attester";
  /** Only one process with this name works at a time. A second one waits, and is healthy. */
  singleton: boolean;
  /** Has to succeed before the service counts as ready, for example connecting to the chain. */
  prepare: (env: z.infer<z.ZodObject<Shape>>, tools: { log: Logger; signal: AbortSignal }) => Promise<Prepared>;
  /** Works until `signal` fires. */
  run: (service: Service<z.infer<z.ZodObject<Shape>>>, prepared: Prepared) => Promise<void>;
};

async function waitForSchema(database: Database, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + WAIT_FOR_SCHEMA_MS;
  for (;;) {
    const version = await schemaVersion(database.db).catch((error: unknown) => error as Error);
    if (typeof version === "number" && version >= SCHEMA_VERSION) return;
    signal.throwIfAborted();
    if (Date.now() > deadline) {
      throw version instanceof Error
        ? new Error("the database could not be reached for five minutes", { cause: version })
        : new Error(`the database is at version ${version}, this service needs ${SCHEMA_VERSION}`);
    }
    await pause(2_000, signal);
  }
}

/**
 * Runs a service until it is told to stop, and ends the process. Losing the lock, or finding
 * that somebody built the database anew, ends the process with an error, so that Railway
 * starts one that remembers nothing.
 */
export async function startService<Shape extends z.ZodRawShape, Prepared>(
  options: ServiceOptions<Shape, Prepared>,
): Promise<never> {
  const { name } = options;
  const base = readEnv(common);
  const log = createLogger(name, base.APP_ENV, base.APP_COMMIT.slice(0, 7));
  const heartbeatMs = base.APP_ENV === "rehearsal" ? 5_000 : 30_000;
  const leaveSoon = () => {
    setTimeout(() => {
      log.warn("the work did not stop in time");
      process.exit(1);
    }, STOP_WITHIN_MS).unref();
  };
  const stop = new AbortController();
  for (const reason of ["SIGTERM", "SIGINT"] as const) {
    process.once(reason, () => {
      log.info({ reason }, "stopping");
      stop.abort(new Error(`received ${reason}`));
      leaveSoon();
    });
  }

  let failed = false;
  // The API serves /readyz itself, together with everything else.
  const health = name === "api" ? null : await startHealthServer(base.PORT, ["database", "setup"]);
  const database = openDatabase({
    url: base.DATABASE_URL,
    ...(options.schema === undefined ? {} : { schema: options.schema }),
    onConnectionError: (error) => {
      log.warn({ err: error }, "a database connection broke");
    },
  });
  const alerts = new Alerts({ log, webhook: base.ALERT_WEBHOOK_URL || null, origin: `${base.APP_ENV} ${name}` });
  const detail: HeartbeatDetail = { state: "working" };
  /** Answers whether there was no heartbeat of this service yet. */
  const beat = async (): Promise<boolean> => {
    const peakMemoryMb = Math.ceil(process.resourceUsage().maxRSS / 1_024); // the most that this process has ever used
    const values = { version: base.APP_COMMIT, detail: { ...detail, alerts: alerts.recent, peakMemoryMb }, at: sql`now()` };
    const [row] = await database.db
      .insert(heartbeats)
      .values({ service: name, ...values })
      .onConflictDoUpdate({ target: heartbeats.service, set: values })
      .returning({ isNew: sql<boolean>`xmax = 0` }); // Postgres notes there which transaction replaced a row
    return row?.isNew === true;
  };

  try {
    const env = readEnv(options.variables);
    await waitForSchema(database, stop.signal);
    health?.set("database", true);
    const prepared = await options.prepare(env, { log, signal: stop.signal });
    health?.set("setup", true);

    const work = async (mayWork: AbortSignal) => {
      const rebuilt = new AbortController();
      const signal = AbortSignal.any([mayWork, rebuilt.signal]);
      signal.addEventListener("abort", leaveSoon, { once: true });
      const report = (change: Partial<HeartbeatDetail>) => void Object.assign(detail, change);
      report({ startedAt: new Date().toISOString() }); // not earlier, because it may have waited until now
      const [former] = await database.db.select({ detail: heartbeats.detail }).from(heartbeats).where(eq(heartbeats.service, name));
      alerts.restore(former?.detail.alerts ?? []);
      let hasBeaten = false;
      const send = () => {
        beat().then((isNew) => {
          if (isNew && hasBeaten) rebuilt.abort(new Error("the database was built anew while this service was running"));
          hasBeaten = true;
        }, (error: unknown) => {
          log.warn({ err: error }, "the heartbeat was not stored");
        });
      };
      send();
      const pulse = setInterval(send, heartbeatMs);
      try {
        log.info("started");
        await options.run({
          env, log, database, signal, report,
          alert: (code, message, context) => {
            alerts.raise(code, message, context);
          },
        }, prepared);
      } finally {
        clearInterval(pulse);
      }
      if (stop.signal.aborted) return;
      signal.throwIfAborted();
      throw new Error("the work ended although nothing had told it to");
    };
    if (options.singleton) {
      await database.withSingleton(name, work, {
        signal: stop.signal,
        onWaiting: () => {
          log.info("another instance is working, waiting for it to stop");
        },
      });
    } else {
      await work(stop.signal);
    }
  } catch (error) {
    if (!stop.signal.aborted) {
      failed = true;
      log.fatal({ err: error }, "the service failed");
    }
  }
  await Promise.allSettled([health?.close(), database.close()]);
  log.info("stopped");
  process.exit(failed ? 1 : 0);
}
