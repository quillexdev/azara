import { policyHashFor } from "@azara/chain/distributor";
import type { Db } from "@azara/db";
import { policies } from "@azara/db/schema";
import type { distributors } from "@azara/db/schema";
import type { Hex, Policy } from "@azara/protocol";
import { inArray } from "drizzle-orm";

export type DistributorRow = typeof distributors.$inferSelect;

/** The rules behind these hashes, as far as anybody has uploaded them. */
export async function readPolicies(db: Db, hashes: readonly Hex[]): Promise<(hash: Hex) => Policy | null> {
  const unique = [...new Set(hashes)];
  const rows = unique.length === 0 ? [] : await db.select({ hash: policies.hash, body: policies.body }).from(policies).where(inArray(policies.hash, unique));
  const known = new Map(rows.map(({ hash, body }) => [hash, body]));
  return (hash) => known.get(hash) ?? null;
}

/** The rules for the period that comes next. A scheduled change can apply before the contract has noted it. */
export function nextPolicyHash({ policyHash, pendingPolicy, nextPeriodStart }: DistributorRow): Hex {
  const pending = pendingPolicy === null ? null : { policyHash: pendingPolicy.policyHash, effectiveAt: BigInt(pendingPolicy.effectiveAt) };
  return policyHashFor({ policyHash, pendingPolicy: pending }, nextPeriodStart);
}
