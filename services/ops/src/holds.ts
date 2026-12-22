// Lets the publisher try a period again that it holds back. The issuer releases an epoch that they
// cancelled themselves, by signature. Everything else needs an operator who has found the cause.
import type { Db } from "@azara/db";
import { distributors, epochJobs, policies, tokens } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import type { HoldCode } from "@azara/protocol/errors";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";

/** The publisher looks at these again by itself, as soon as somebody has published the right file. */
const NEEDS_A_POLICY: readonly (string | null)[] = ["POLICY_UNKNOWN", "POLICY_MISMATCH"] satisfies HoldCode[];

export type Released = { periodStart: bigint; code: string | null; reason: string | null };

export async function releaseHold(db: Db, distributor: Address): Promise<Released> {
  return await db.transaction(async (tx) => {
    const [job] = await tx.select().from(epochJobs).where(eq(epochJobs.distributor, distributor)).orderBy(desc(epochJobs.periodStart)).limit(1).for("update");
    if (job?.state !== "held") throw new Error(`no epoch of ${distributor} is held`);
    const { periodStart, lastErrorCode: code, lastError: reason } = job;
    if (code === "CANCELLED_BY_ISSUER") throw new Error("the issuer cancelled this epoch, and only they can release it");
    if (NEEDS_A_POLICY.includes(code)) throw new Error("this one waits for the file of its policy, not for an operator");
    // The ID of the epoch stays, because it tells the publisher which cancelled epoch it may replace.
    await tx
      .update(epochJobs)
      .set({ state: "building", attempt: 0, lastErrorCode: null, lastError: null, nextRunAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(eq(epochJobs.distributor, distributor), eq(epochJobs.periodStart, periodStart)));
    // A token that was given up gets another chance as well.
    const named = tx
      .select({ token: sql<string>`${policies.body} ->> 'token'` })
      .from(policies)
      .innerJoin(distributors, or(eq(policies.hash, distributors.policyHash), eq(policies.hash, sql`${distributors.pendingPolicy} ->> 'policyHash'`)))
      .where(eq(distributors.address, distributor));
    await tx.update(tokens).set({ status: "ok" }).where(inArray(tokens.address, named));
    return { periodStart, code, reason };
  });
}
