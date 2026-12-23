// The connection every service opens. Amounts, blocks and times leave this package
// as bigint, never as the text that Postgres sends.
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { holdLock } from "./lock.ts";
import type { LockOptions } from "./lock.ts";
import * as schema from "./schema.ts";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type DatabaseOptions = {
  url: string;
  /** Where unqualified table names are looked up first. The attester uses its own schema. */
  schema?: "public" | "attester";
  maxConnections?: number;
  /** Called when an idle connection breaks. The pool replaces it by itself. */
  onConnectionError?: (error: Error) => void;
};

export type Database = {
  db: Db;
  /** Runs `run` in only one process at a time. A second process waits for its turn. */
  withSingleton<T>(name: string, run: (signal: AbortSignal) => Promise<T>, options?: LockOptions): Promise<T>;
  close(): Promise<void>;
};

export function openDatabase(options: DatabaseOptions): Database {
  const connection: pg.ClientConfig = {
    connectionString: options.url,
    options: `-c search_path=${options.schema === "attester" ? "attester,public" : "public"}`,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
  };
  const pool = new pg.Pool({ ...connection, max: options.maxConnections ?? 10, statement_timeout: 120_000 });
  pool.on("error", (error) => options.onConnectionError?.(error));
  // The pool listens only while a connection is idle. One that breaks inside of a transaction would end the
  // process, although the transaction reports the failure by itself.
  pool.on("connect", (client) => client.on("error", () => undefined));
  return {
    db: drizzle({ client: pool, schema, casing: "snake_case" }),
    withSingleton: (name, run, lockOptions) => holdLock(connection, name, run, lockOptions),
    close: () => pool.end(),
  };
}

/** The version the database is at, or 0 before the first migration. */
export async function schemaVersion(db: Db): Promise<number> {
  const { rows } = await db.execute<{ version: number | null }>(
    sql`select case when to_regclass('public.schema_migrations') is null then 0 else 1 end as version`,
  );
  if (rows[0]?.version !== 1) return 0;
  const applied = await db.execute<{ version: number | null }>(
    sql`select max(version) as version from public.schema_migrations`,
  );
  return applied.rows[0]?.version ?? 0;
}
