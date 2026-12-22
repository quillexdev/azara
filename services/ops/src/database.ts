// Prepares the database as its administrator. Everything else works with the roles that
// this creates. See docs/06 section 2.
import { migrate, prepareRoles } from "@azara/db";
import pg from "pg";
import { z } from "zod";

const password = z.string().min(16);

export const databaseAdmin = {
  DATABASE_ADMIN_URL: z.string().startsWith("postgres"),
  APP_DB_PASSWORD: password,
  ATTESTER_DB_PASSWORD: password,
  MIGRATOR_DB_PASSWORD: password,
};

export type DatabaseAdmin = z.infer<z.ZodObject<typeof databaseAdmin>>;

/** Creates the three roles, or gives them these passwords, and brings the tables up to date. */
export async function setUpDatabase(env: DatabaseAdmin): Promise<string[]> {
  await prepareRoles(env.DATABASE_ADMIN_URL, {
    app: env.APP_DB_PASSWORD, attester: env.ATTESTER_DB_PASSWORD, migrator: env.MIGRATOR_DB_PASSWORD,
  });
  return await migrateAsOwner(env);
}

/** The tables belong to the role that creates them, so that has to be the migrator. */
async function migrateAsOwner(env: DatabaseAdmin): Promise<string[]> {
  const url = new URL(env.DATABASE_ADMIN_URL);
  url.username = "azara_migrator";
  url.password = encodeURIComponent(env.MIGRATOR_DB_PASSWORD);
  return await migrate(url.href);
}

async function asAdmin<T>(env: DatabaseAdmin, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: env.DATABASE_ADMIN_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** Takes the database away from every service, or gives it back. */
export async function lockServices(env: DatabaseAdmin, isLocked: boolean): Promise<void> {
  await asAdmin(env, async (client) => {
    for (const role of ["azara_app", "azara_attester"]) await client.query(`alter role ${role} ${isLocked ? "nologin" : "login"}`);
    if (!isLocked) return;
    await client.query(
      `select pg_terminate_backend(pid) from pg_stat_activity
       where datname = current_database() and usename in ('azara_app', 'azara_attester')`,
    );
  });
}

/** Removes every table and creates them again, empty. */
export async function rebuildDatabase(env: DatabaseAdmin): Promise<string[]> {
  await asAdmin(env, async (client) => {
    await client.query("begin");
    await client.query("drop schema if exists attester cascade");
    await client.query("drop schema public cascade");
    await client.query("create schema public authorization azara_migrator");
    await client.query("commit");
  });
  return await migrateAsOwner(env);
}
