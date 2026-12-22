// Publishes the source of every new contract, so that anyone can read it in the block explorer.
import type { Explorer, SourceSubmission } from "@azara/chain/explorer";
import type { Sourcify } from "@azara/chain/sourcify";
import type { Db } from "@azara/db";
import { contractArtifacts, sourceChecks } from "@azara/db/schema";
import type { Logger } from "@azara/shared";
import { and, asc, eq, lte, sql } from "drizzle-orm";

const COMPILER = "v0.8.30+commit.73712a01";
/** Minutes to wait after each attempt. After the last one the job gives up. */
const RETRY_MINUTES = [2, 10, 60, 360, 1_440];
/** An explorer that has not accepted the source by then never will. */
const EXPLORER_ATTEMPTS = 2;
const PER_ROUND = 10;

export type SourceContext = {
  db: Db;
  explorer: Pick<Explorer, "isVerified" | "submitSource">;
  sourcify: Pick<Sourcify, "isVerified" | "verify">;
  log: Logger;
};

export async function verifySources(context: SourceContext, signal: AbortSignal): Promise<void> {
  const { db, log } = context;
  const due = await db
    .select()
    .from(sourceChecks)
    .where(and(eq(sourceChecks.state, "waiting"), lte(sourceChecks.nextRunAt, sql`now()`)))
    .orderBy(asc(sourceChecks.nextRunAt))
    .limit(PER_ROUND);
  for (const { address, name, constructorArgs, attempt } of due) {
    signal.throwIfAborted();
    const change = (values: Partial<typeof sourceChecks.$inferInsert>) =>
      db.update(sourceChecks).set(values).where(eq(sourceChecks.address, address));
    if (attempt > RETRY_MINUTES.length) {
      await change({ state: "given_up" });
      log.warn({ address, name }, "nobody accepted the source of a contract");
      continue;
    }
    const again = { attempt: attempt + 1, nextRunAt: new Date(Date.now() + (RETRY_MINUTES[attempt] ?? 0) * 60_000) };
    try {
      const [artifact] = await db.select().from(contractArtifacts).where(eq(contractArtifacts.name, name));
      if (artifact === undefined) throw new Error(`there is no build of ${name} to hand in`);
      const isDone = await handIn(context, attempt, {
        address, constructorArgs, compilerVersion: COMPILER, contractName: `src/${name}.sol:${name}`, standardJson: JSON.stringify(artifact.standardJson),
      });
      await change({ lastError: null, ...(isDone ? { state: "verified" } : again) });
    } catch (error) {
      await change({ lastError: String(error).slice(0, 500), ...again });
    }
  }
}

/**
 * Returns whether the source is public by now. The explorer decides a while after it got it, so
 * the next attempt looks. The one of mainnet turns servers away, but it takes over what Sourcify
 * has, and Sourcify answers at once.
 */
async function handIn({ explorer, sourcify, log }: SourceContext, attempt: number, submission: SourceSubmission): Promise<boolean> {
  const { address } = submission;
  try {
    if (await explorer.isVerified(address)) return true;
    if (attempt < EXPLORER_ATTEMPTS) {
      await explorer.submitSource(submission);
      return false;
    }
  } catch (error) {
    log.info({ err: error, address }, "the explorer did not take the source, asking Sourcify");
  }
  if (!(await sourcify.isVerified(address))) await sourcify.verify(submission);
  return true;
}
