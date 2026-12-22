// Runs the files in migrations/ in order, each once and in its own transaction.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

/** Next to `src` in the repository, and next to `dist` in an image. */
const MIGRATIONS = new URL("../migrations/", import.meta.url);

/** Brings the database up to date and returns the names of the files that ran. */
export async function migrate(url: string, directory: URL = MIGRATIONS): Promise<string[]> {
  const files = (await readdir(directory)).filter((name) => /^\d{4}_\w+\.sql$/.test(name)).sort();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("select pg_advisory_lock(hashtextextended('azara-migrations', 0))");
    await client.query(`create table if not exists public.schema_migrations (
      version integer primary key,
      name text not null,
      sha256 text not null,
      applied_at timestamptz not null default now()
    )`);
    const { rows } = await client.query<{ version: number; sha256: string }>(
      "select version, sha256 from public.schema_migrations",
    );
    const applied = new Map(rows.map(({ version, sha256 }) => [version, sha256]));
    const ran: string[] = [];
    for (const name of files) {
      const text = await readFile(new URL(name, directory), "utf8");
      const sha256 = createHash("sha256").update(text).digest("hex");
      const version = Number(name.slice(0, 4));
      const known = applied.get(version);
      if (known === sha256) continue;
      if (known !== undefined) throw new Error(`${name} changed after it ran. Add a new migration instead`);
      await client.query("begin");
      try {
        await client.query(text);
        await client.query("insert into public.schema_migrations (version, name, sha256) values ($1, $2, $3)", [
          version, name, sha256,
        ]);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw new Error(`${name} failed, and nothing in it was kept`, { cause: error });
      }
      ran.push(name);
    }
    return ran;
  } finally {
    await client.end();
  }
}
