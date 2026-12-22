import type { Db } from "@azara/db";
import { distributors, epochJobs, policies, tokens } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { canonicalizePolicy, hashPolicy, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { releaseHold } from "./holds.ts";

const DISTRIBUTOR: Address = `0x${"d1".repeat(20)}`;
const TOKEN: Address = `0x${"70".repeat(20)}`;
const policy: Policy = {
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "holders-twab", token: TOKEN, exclude: [],
  periodSeconds: "3600", minPool: "1", minAmount: "0",
};
let database: TestDatabase;
let db: Db;

beforeAll(async () => {
  database = await createTestDatabase(inject("postgresPort"));
  ({ db } = database.app);
  const policyHash = hashPolicy(policy);
  await db.insert(policies).values({ hash: policyHash, body: policy, canonical: canonicalizePolicy(policy) });
  await db.insert(tokens).values({ address: TOKEN, symbol: "T", name: "Token", decimals: 18, status: "over_capacity" });
  const [issuer, tx]: [Address, Hex] = [`0x${"15".repeat(20)}`, `0x${"01".repeat(32)}`];
  await db.insert(distributors).values({
    address: DISTRIBUTOR, factory: `0x${"fa".repeat(20)}`, owner: issuer, asset: ZERO_ADDRESS, publisher: `0x${"bb".repeat(20)}`,
    attester: `0x${"aa".repeat(20)}`, policyHash, reviewPeriod: 60n, claimWindow: 600n, roleDelay: 60n, staleAfter: 60n, startAt: 0n,
    nextPeriodStart: 3_600n, createdBlock: 1n, createdTx: tx, createdTime: 1n,
  });
});
afterAll(async () => {
  await database.drop();
});

const hold = async (lastErrorCode: string) => {
  await db.delete(epochJobs);
  await db.insert(epochJobs).values([
    { distributor: DISTRIBUTOR, periodStart: 0n, state: "done", epochId: 1 },
    { distributor: DISTRIBUTOR, periodStart: 3_600n, state: "held", epochId: 2, attempt: 4, lastErrorCode, lastError: "why", nextRunAt: new Date(Date.now() + 3_600_000) },
  ]);
};
const newest = async () => (await db.select().from(epochJobs).where(eq(epochJobs.periodStart, 3_600n)))[0];

describe("a held epoch", () => {
  it("is computed again after an operator has released it, in place of the same cancelled one", async () => {
    await hold("ATTESTER_REJECTED");
    expect(await releaseHold(db, DISTRIBUTOR)).toEqual({ periodStart: 3_600n, code: "ATTESTER_REJECTED", reason: "why" });
    expect(await newest()).toMatchObject({ state: "building", epochId: 2, attempt: 0, lastErrorCode: null, lastError: null });
    expect((await newest())?.nextRunAt.getTime()).toBeLessThanOrEqual(Date.now() + 1_000);
    expect(await db.select().from(tokens)).toMatchObject([{ status: "ok" }]);
    await expect(releaseHold(db, DISTRIBUTOR)).rejects.toThrow("no epoch of");
  });

  it.each([
    ["CANCELLED_BY_ISSUER", "only they can release it"],
    ["POLICY_UNKNOWN", "waits for the file of its policy"],
  ])("that somebody else has to release stays held: %s", async (code, reason) => {
    await hold(code);
    await expect(releaseHold(db, DISTRIBUTOR)).rejects.toThrow(reason);
    expect(await newest()).toMatchObject({ state: "held", lastErrorCode: code });
  });
});
