// Hands the source of every new contract to the block explorer, so that anyone can read it there.
import type { Explorer } from "@azara/chain/explorer";
import type { Db } from "@azara/db";
import { contractArtifacts, sourceChecks } from "@azara/db/schema";
import type { Logger } from "@azara/shared";
import { and, asc, eq, lte, sql } from "drizzle-orm";

const COMPILER = "v0.8.30+commit.73712a01";
/** Minutes to wait after each attempt. After the last one the job gives up. */
const RETRY_MINUTES = [2, 10, 60, 360, 1_440];
const PER_ROUND = 10;

export async function verifySources({ db, explorer, log }: { db: Db; explorer: Explorer; log: Logger }): Promise<void> {
  const due = await db
    .select()
    .from(sourceChecks)
    .where(and(eq(sourceChecks.state, "waiting"), lte(sourceChecks.nextRunAt, sql`now()`)))
    .orderBy(asc(sourceChecks.nextRunAt))
    .limit(PER_ROUND);
  for (const { address, name, constructorArgs, attempt } of due) {
    const change = (values: Partial<typeof sourceChecks.$inferInsert>) =>
      db.update(sourceChecks).set(values).where(eq(sourceChecks.address, address));
    try {
      if (await explorer.isVerified(address)) {
        await change({ state: "verified", lastError: null });
        continue;
      }
      if (attempt >= RETRY_MINUTES.length) {
        await change({ state: "given_up" });
        log.warn({ address, name }, "the explorer did not accept the source");
        continue;
      }
      const [artifact] = await db.select().from(contractArtifacts).where(eq(contractArtifacts.name, name));
      if (artifact === undefined) throw new Error(`there is no build of ${name} to hand in`);
      await explorer.submitSource({
        address, constructorArgs, compilerVersion: COMPILER,
        contractName: `src/${name}.sol:${name}`,
        standardJson: JSON.stringify(artifact.standardJson),
      });
      await change({ attempt: attempt + 1, lastError: null, nextRunAt: inMinutes(RETRY_MINUTES[attempt] ?? 1_440) });
    } catch (error) {
      const nextRunAt = inMinutes(RETRY_MINUTES[attempt] ?? 1_440);
      await change({ attempt: attempt + 1, lastError: String(error).slice(0, 500), nextRunAt });
    }
  }
}

function inMinutes(minutes: number): Date {
  return new Date(Date.now() + minutes * 60_000);
}
