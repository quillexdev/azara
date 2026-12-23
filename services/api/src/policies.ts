import { policyHashFor } from "@azara/chain/distributor";
import type { Db } from "@azara/db";
import { policies } from "@azara/db/schema";
import { distributors } from "@azara/db/schema";
import type { Hex, Policy } from "@azara/protocol";
import { inArray, sql } from "drizzle-orm";

export type DistributorRow = typeof distributors.$inferSelect;

/** The rules behind these hashes, as far as anybody has uploaded them. */
export async function readPolicies(db: Db, hashes: readonly Hex[]): Promise<(hash: Hex) => Policy | null> {
  const unique = [...new Set(hashes)];
  const rows = unique.length === 0 ? [] : await db.select({ hash: policies.hash, body: policies.body }).from(policies).where(inArray(policies.hash, unique));
  const known = new Map(rows.map(({ hash, body }) => [hash, body]));
  return (hash) => known.get(hash) ?? null;
}

/** What a row says about the rules, in the form that the services share. */
export function rulesOf({ policyHash, pendingPolicy }: DistributorRow) {
  return { policyHash, pendingPolicy: pendingPolicy === null ? null : { policyHash: pendingPolicy.policyHash, effectiveAt: BigInt(pendingPolicy.effectiveAt) } };
}

/** The rules for the period that comes next. A scheduled change can apply before the contract has noted it. */
export function nextPolicyHash(row: DistributorRow): Hex {
  return policyHashFor(rulesOf(row), row.nextPeriodStart);
}

/** The same for a query. */
export const NEXT_POLICY_HASH = sql`case
  when ${distributors.nextPeriodStart} >= (${distributors.pendingPolicy} ->> 'effectiveAt')::bigint then ${distributors.pendingPolicy} ->> 'policyHash'
  else ${distributors.policyHash} end`;
