// The steps around the deployment, when the contracts or the money are not what they should be.
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { contractArtifacts } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { afterAll, beforeAll, beforeEach, expect, inject, it } from "vitest";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { deployFactory, deployTestAssets } from "../contracts/deploy.ts";
import { openTestOps } from "../testing/environment.ts";
import type { TestOps } from "../testing/environment.ts";
import { ETHER, newAddress } from "../testing/setup.ts";
import { checkDeployment, supplyServices } from "./deployment.ts";
import { paceOf } from "./pace.ts";
import { NeedsAgent } from "./steps.ts";

const { signal } = new AbortController();

let chain: TestChain;
let database: TestDatabase;
let builds: ContractBuilds;
let ops: TestOps;

beforeAll(async () => {
  builds = buildContracts();
  [chain, database] = await Promise.all([startChain(), createTestDatabase(inject("postgresPort"))]);
});
afterAll(async () => {
  chain.stop();
  await database.drop();
});
beforeEach(async () => {
  await database.app.db.delete(contractArtifacts);
  ops = openTestOps({ appEnv: "rehearsal", client: chain.reader, database: database.app, builds });
  await chain.client.setBalance({ address: ops.treasury, value: 100n * ETHER });
  await ops.withTreasury(signal, async (context) => {
    await deployFactory(context);
    await deployTestAssets(context);
  });
});

it("keeps the build whose factory is on chain, and no other one", async () => {
  await expect(checkDeployment(ops)).resolves.toBe("The factory passed 10 checks: its address, its code and every value that is fixed for good.");
  expect(await database.app.db.$count(contractArtifacts)).toBe(3);
});

it("needs an agent when the factory names somebody else", async () => {
  const stranger = newAddress();
  const refused = checkDeployment({ ...ops, operators: { ...ops.operators, attester: stranger } });
  await expect(refused).rejects.toBeInstanceOf(NeedsAgent);
  await expect(refused).rejects.toThrow(
    `The factory is not what was built: code, it differs from the build. attester, it is ${ops.operators.attester}, not ${stranger}.`,
  );
  expect(await database.app.db.$count(contractArtifacts)).toBe(0);
});

it("says how much ETH is missing when the Treasury can't supply both operators", async () => {
  await chain.client.setBalance({ address: ops.treasury, value: ETHER / 1_000n });
  const notes: string[] = [];
  const supplying = supplyServices(ops, paceOf("rehearsal", null), { detail: {}, note: ({ message }) => {
    if (message !== undefined) notes.push(message);
    return Promise.resolve();
  } }, signal);
  await expect(supplying).rejects.toThrow(/^The Treasury needs \d+\.\d+ ETH more for the gas of the operators\.$/);
  expect(notes).toEqual(["Sharing out gas."]);
});
