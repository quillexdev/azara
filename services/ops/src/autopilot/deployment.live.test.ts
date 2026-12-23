// The steps around the deployment, when the contracts or the money are not what they should be.
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { contractArtifacts } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import type { PublicClient } from "viem";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { deployFactory, deployTestAssets } from "../contracts/deploy.ts";
import { openTestOps } from "../testing/environment.ts";
import { distributeGas } from "../funding.ts";
import type { TestOps } from "../testing/environment.ts";
import { ETHER, lying, newAddress } from "../testing/setup.ts";
import { costOfCanary } from "./canary.ts";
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
afterEach(() => {
  vi.useRealTimers();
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

it("finds the factory although the next server is still a block behind", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date() }); // the time it waits stands still, however busy the machine is
  let looks = 0;
  const behind = lying(chain.reader, { getCode: (args) => (++looks < 3 ? Promise.resolve(undefined) : chain.reader.getCode(args)) });
  await expect(checkDeployment({ ...ops, client: behind })).resolves.toMatch(/^The factory passed 10 checks/);
  expect(looks).toBe(3);
});

describe("while no server knows the factory", () => {
  let away: PublicClient;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
    away = lying(chain.reader, { getCode: () => {
      vi.setSystemTime(Date.now() + 3_000);
      return Promise.resolve(undefined);
    } });
  });

  it("leaves it to the next try, because that passes", async () => {
    const failed = checkDeployment({ ...ops, client: away });
    await expect(failed).rejects.toThrow(`The RPC does not show the factory at ${ops.config.factory} yet.`);
    await expect(failed).rejects.not.toBeInstanceOf(NeedsAgent);
  });

  it("needs an agent when the address is wrong too, because that stays", async () => {
    const [other, { factory }] = [newAddress(), ops.config];
    const refused = checkDeployment({ ...ops, client: away, treasury: other });
    await expect(refused).rejects.toBeInstanceOf(NeedsAgent);
    await expect(refused).rejects.toThrow(`The factory is not what was built: address, it is ${factory}, not 0x`);
  });
});

describe("supplying the services", () => {
  const MISSING = /^The Treasury needs \d+\.\d+ ETH more for the gas of the operators\.$/;
  let notes: string[];
  const supply = () => supplyServices(ops, paceOf("rehearsal", null), { detail: {}, note: ({ message }) => {
    if (message !== undefined) notes.push(message);
    return Promise.resolve();
  } }, signal);

  beforeEach(() => {
    notes = [];
  });

  it("says how much ETH is missing for both operators", async () => {
    await chain.client.setBalance({ address: ops.treasury, value: ETHER / 1_000n });
    await expect(supply()).rejects.toThrow(MISSING);
    expect(notes).toEqual(["Sharing out gas."]);
  });

  it("leaves what the first payout costs", async () => {
    const costs = await costOfCanary(ops);
    await chain.client.setBalance({ address: ops.treasury, value: 2n * costs });
    await expect(supply()).rejects.toThrow(MISSING);
    expect(await chain.client.getBalance({ address: ops.operators.publisher })).toBeGreaterThan(costs / 2n);
    expect(await chain.client.getBalance({ address: ops.treasury })).toBeGreaterThanOrEqual(costs);
  });

  it("needs an agent when an operator has emptied its wallet within days", async () => {
    const { client, operators } = ops;
    await ops.withTreasury(signal, ({ treasury }) => distributeGas({ client, operators, treasury }));
    await chain.client.setBalance({ address: operators.attester, value: 0n });
    const refused = supply();
    await expect(refused).rejects.toBeInstanceOf(NeedsAgent);
    await expect(refused).rejects.toThrow(`The attester has got gas for weeks within the last days, and it is nearly gone, so it gets no more for now. Find out where the ETH of ${operators.attester} went.`);
  });
});
