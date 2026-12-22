// Takes single services out of the game and lets them back in. Each of these works only while it
// holds a lock in the database, and that is all that `ops` needs to reach. See D-47.
import { pause } from "@azara/shared";
import pg from "pg";
import { asAdmin } from "../../database.ts";
import type { DatabaseAdmin } from "../../database.ts";
import { present } from "../check.ts";

/** The API has no such lock, because any number of them may work at the same time. */
export type Worker = "indexer" | "publisher" | "attester";

/** The connections of a service that have the lock or wait for it, as process IDs of Postgres. */
export type Crew = { working: number | null; waiting: number[] };

/** Between two looks at who else wants the lock. */
const LOOK_EVERY_MS = 200;

/** Postgres shows the number of such a lock in two halves. */
const LOCK_OF_SERVICE = `locktype = 'advisory' and objsubid = 1 and database = (select oid from pg_database where datname = current_database())
  and (classid::bigint << 32) | objid::bigint = hashtextextended($1, 0)`;

export async function crewOf(env: DatabaseAdmin, name: Worker): Promise<Crew> {
  const { rows } = await asAdmin(env, (client) =>
    client.query<{ pid: number; granted: boolean }>(`select pid, granted from pg_locks where ${LOCK_OF_SERVICE} order by pid`, [name]),
  );
  return { working: rows.find(({ granted }) => granted)?.pid ?? null, waiting: rows.filter(({ granted }) => !granted).map(({ pid }) => pid) };
}

/**
 * Cuts off the process that works. It ends within seconds, whatever it is doing, and the platform
 * starts a new one. Returns the connection that it had.
 */
export async function killWorker(env: DatabaseAdmin, name: Worker): Promise<number> {
  const { rows } = await asAdmin(env, (client) =>
    client.query<{ pid: number }>(`select pid, pg_terminate_backend(pid) from pg_locks where ${LOCK_OF_SERVICE} and granted`, [name]),
  );
  return present(rows[0], `no ${name} was working`).pid;
}

/** Ends every process of a service, and keeps new ones from working until the returned function is called. */
export async function holdWorkers(env: DatabaseAdmin, name: Worker, signal: AbortSignal): Promise<() => Promise<void>> {
  const client = new pg.Client({ connectionString: env.DATABASE_ADMIN_URL });
  client.on("error", () => undefined); // whoever uses it next gets the same error
  await client.connect();
  try {
    const { rows: [own] } = await client.query<{ pid: number }>("select pg_backend_pid() as pid");
    let isOurs = false;
    // Whoever asks later waits behind this. Those who were there before have to go.
    const turn = client.query("select pg_advisory_lock(hashtextextended($1, 0))", [name]).then(() => { isOurs = true; });
    while (!isOurs) {
      signal.throwIfAborted();
      await asAdmin(env, (admin) => admin.query(`select pg_terminate_backend(pid) from pg_locks where ${LOCK_OF_SERVICE} and pid <> $2`, [name, own?.pid]));
      await Promise.race([turn, pause(LOOK_EVERY_MS, signal)]);
    }
    return () => client.end();
  } catch (error) {
    await client.end();
    throw error;
  }
}
