// Creates the three roles from docs/06 section 2. Runs once per environment, as the
// administrator that Railway creates, before the first migration.
import pg from "pg";

export type RolePasswords = { app: string; attester: string; migrator: string };

/** Creates the roles or gives existing ones a new password. */
export async function prepareRoles(adminUrl: string, passwords: RolePasswords): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const database = client.escapeIdentifier(client.database ?? "postgres");
    await client.query("begin");
    for (const [name, password] of Object.entries(passwords)) {
      const role = `azara_${name}`;
      const { rowCount } = await client.query("select from pg_roles where rolname = $1", [role]);
      const verb = rowCount === 0 ? "create" : "alter";
      await client.query(`${verb} role ${role} with login password ${client.escapeLiteral(password)}`);
    }
    await client.query(`revoke all on database ${database} from public`);
    await client.query(`grant connect on database ${database} to azara_app, azara_attester, azara_migrator`);
    await client.query(`grant create on database ${database} to azara_migrator`);
    await client.query("alter schema public owner to azara_migrator");
    await client.query("revoke create on schema public from public");
    await client.query("commit");
  } finally {
    await client.end(); // an unfinished transaction is rolled back
  }
}
