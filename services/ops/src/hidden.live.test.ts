import { readSetting } from "@azara/db";
import { distributors, epochs } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { ZERO_ADDRESS } from "@azara/protocol";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { countActive, hideDistributors } from "./hidden.ts";
import { newAddress } from "./testing/setup.ts";

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase(inject("postgresPort"));
});
afterAll(async () => {
  await database.drop();
});

it("keeps what is hidden already, also when several processes hide something at the same time", async () => {
  const { db } = database.app;
  const addresses = Array.from({ length: 12 }, newAddress);
  await Promise.all(addresses.map((address) => hideDistributors(db, [address])));
  await hideDistributors(db, addresses.slice(0, 3));
  await hideDistributors(db, []);
  expect(await readSetting(db, "hidden_distributors")).toEqual({ addresses: [...addresses].sort() });
});

it("counts the distributors that have opened two epochs, without the hidden ones", async () => {
  const { db } = database.app;
  const some = `0x${"11".repeat(32)}` as const;
  const create = async (opened: readonly ("review" | "closed" | "cancelled")[], claimableAt = 1_000n) => {
    const distributor = newAddress();
    await db.insert(distributors).values({
      address: distributor, factory: some.slice(0, 42) as typeof distributor, owner: distributor, asset: ZERO_ADDRESS, publisher: distributor, attester: distributor,
      policyHash: some, reviewPeriod: 15n, claimWindow: 60n, roleDelay: 120n, staleAfter: 120n, startAt: 0n, nextPeriodStart: 0n, createdBlock: 1n, createdTx: some, createdTime: 0n,
    });
    await db.insert(epochs).values(opened.map((status, i) => ({
      distributor, id: i + 1, publisher: distributor, status, root: some, dataHash: some, policyHash: some, dataUri: "", pool: 1n, total: 1n, recipients: 1n,
      periodStart: 0n, periodEnd: 1n, startBlock: 0n, endBlock: 1n, proposedBlock: 2n, proposedAt: 0n, proposeTx: some, claimableAt,
    })));
    return distributor;
  };
  await create(["closed", "review"]);
  await create(["closed", "closed", "review"]);
  const hidden = await create(["closed", "review"]);
  await create(["review"]);
  await create(["closed", "cancelled"]);
  await create(["review", "review"], 2_000n);
  expect(await countActive(db, 1_000n)).toBe(3);
  await hideDistributors(db, [hidden]);
  expect(await countActive(db, 1_000n)).toBe(2);
  expect(await countActive(db, 999n)).toBe(0);
});
