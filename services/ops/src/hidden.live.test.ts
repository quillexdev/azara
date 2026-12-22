import { readSetting } from "@azara/db";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { hideDistributors } from "./hidden.ts";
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
