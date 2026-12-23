// Who gets gas from the Treasury, and when nobody does.
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { launchSteps, outboxTxs } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import type { Address } from "@azara/protocol";
import type { LaunchStepId } from "@azara/protocol/launch";
import { eq, sql } from "drizzle-orm";
import type { PublicClient } from "viem";
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it, vi } from "vitest";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { deployFactory, deployTestAssets } from "../contracts/deploy.ts";
import { operatorNeeds, readGasPrices } from "../gas.ts";
import { openTestOps } from "../testing/environment.ts";
import type { TestOps } from "../testing/environment.ts";
import { ETHER, lying } from "../testing/setup.ts";
import { createWallets, replaceTreasury } from "../wallets.ts";
import type { Wallets } from "../wallets.ts";
import { createGasWatch } from "./gas-watch.ts";

const { signal } = new AbortController();
/** The first round of a new process. */
const watchGas = async (ops: TestOps, stop: AbortSignal) => {
  await createGasWatch(ops)(stop);
};

let chain: TestChain;
let database: TestDatabase;
let builds: ContractBuilds;
let ops: TestOps;

beforeAll(async () => {
  builds = buildContracts();
  [chain, database] = await Promise.all([startChain(), createTestDatabase(inject("postgresPort"))]);
  await chain.client.mine({ blocks: 60 }); // the fee of a new chain falls for a while, and the needs with it
});
afterAll(async () => {
  chain.stop();
  await database.drop();
});
beforeEach(async () => {
  await database.app.db.delete(launchSteps);
  ops = await launch(createWallets("rehearsal"));
});

afterEach(() => void vi.useRealTimers());

/** With all of its contracts, and with money. */
async function launch(wallets: Wallets, client: PublicClient = chain.reader): Promise<TestOps> {
  const launched = openTestOps({ appEnv: "rehearsal", client, database: database.app, builds, wallets });
  await chain.client.setBalance({ address: launched.treasury, value: 100n * ETHER });
  await launched.withTreasury(signal, async (context) => {
    await deployFactory(context);
    await deployTestAssets(context);
  });
  return launched;
}

const balanceOf = (address: Address) => chain.client.getBalance({ address });
const setStep = (id: LaunchStepId, state: "running" | "done" | "needs_agent") =>
  ops.db.insert(launchSteps).values({ id, state }).onConflictDoUpdate({ target: launchSteps.id, set: { state } });

it("fills up an operator that runs low, and leaves the other one alone", async () => {
  const { publisher, attester } = ops.operators;
  await setStep("T4", "done");
  const needs = operatorNeeds(await readGasPrices(chain.reader));
  await chain.client.setBalance({ address: publisher, value: 6n * needs.publisher });
  await chain.client.setBalance({ address: attester, value: 8n * needs.attester });
  const before = await balanceOf(attester);
  await watchGas(ops, signal);
  expect(await balanceOf(publisher)).toBeGreaterThan(20n * needs.publisher);
  expect(await balanceOf(attester)).toBe(before);
  const filled = await balanceOf(publisher);
  await watchGas(ops, signal);
  expect(await balanceOf(publisher)).toBe(filled);
  expect(ops.alarms).toEqual([]);
});

it("sends an operator no more when its gas disappears, and says so", async () => {
  await setStep("T4", "done");
  const { publisher } = ops.operators;
  await watchGas(ops, signal);
  const before = await balanceOf(ops.treasury);
  await chain.client.setBalance({ address: publisher, value: 0n });
  await watchGas(ops, signal);
  expect([await balanceOf(publisher), await balanceOf(ops.treasury)]).toEqual([0n, before]);
  expect(ops.alarms).toEqual([{ code: "LOW_GAS", message: expect.stringContaining(`Find out where the ETH of ${publisher} went`) as string }]);

  await ops.db.update(outboxTxs).set({ sentAt: sql`now() - interval '8 days'` }).where(eq(outboxTxs.sender, ops.treasury));
  await watchGas(ops, signal);
  expect(await balanceOf(publisher)).toBeGreaterThan(0n);
  expect(ops.alarms).toHaveLength(1);
});

it("moves no money because of a peak of the price that ends after a while", async () => {
  let factor = 1n;
  const client = lying(chain.reader, { getGasPrice: async () => factor * (await chain.reader.getGasPrice()) });
  const { operators, ...launched } = await launch(createWallets("rehearsal"), client);
  await setStep("T4", "done");
  const { publisher } = operatorNeeds(await readGasPrices(chain.reader));
  for (const address of Object.values(operators)) await chain.client.setBalance({ address, value: 10n * publisher });

  vi.useFakeTimers({ toFake: ["Date"] });
  const [start, watch] = [Date.now(), createGasWatch({ operators, ...launched })];
  const lookAfter = async (minutes: number) => {
    vi.setSystemTime(start + minutes * 60_000);
    await watch(signal);
    return await balanceOf(operators.publisher);
  };
  expect(await lookAfter(0)).toBe(10n * publisher);
  factor = 5n;
  for (const minutes of [5, 60, 175]) expect(await lookAfter(minutes)).toBe(10n * publisher);
  expect(await lookAfter(185), "this is no peak, but the price of today").toBeGreaterThan(100n * publisher);
  expect(launched.alarms).toEqual([]);
});

it("fills up from a new Treasury as well, although that one uses the same nonces again", async () => {
  await setStep("T4", "done");
  const wallets = createWallets("rehearsal");
  for (const given of [wallets, replaceTreasury(wallets)]) {
    const { operators, treasury, ...launched } = await launch(given);
    await chain.client.setBalance({ address: operators.publisher, value: 0n });
    await watchGas({ ...launched, operators, treasury }, signal);
    expect(await balanceOf(operators.publisher)).toBeGreaterThan(0n);
    expect(await chain.client.getTransactionCount({ address: treasury })).toBeGreaterThan(4);
  }
});

it("asks somebody else while a new Treasury can't send yet, because distributors of an older factory go on", async () => {
  const next = openTestOps({
    appEnv: "rehearsal", client: chain.reader, database: database.app, builds, olderFactories: [ops.config.factory],
  });
  await watchGas(next, signal);
  const { publisher, attester } = next.operators;
  expect(next.alarms).toEqual([{
    code: "LOW_GAS",
    message: `the publisher and the attester will run out of gas, and the new Treasury sends nothing before its contracts exist. Send some ETH to ${publisher} and ${attester}`,
  }]);
  for (const address of [publisher, attester]) await chain.client.setBalance({ address, value: ETHER });
  await watchGas(next, signal);
  expect(next.alarms).toHaveLength(1);
});

it("waits until the launch has given out the first gas", async () => {
  await watchGas(ops, signal);
  await setStep("T4", "running");
  await watchGas(ops, signal);
  expect(await balanceOf(ops.operators.publisher)).toBe(0n);
  expect(ops.alarms).toEqual([]);
});

it("sends nothing while a step needs attention, but says who is running low", async () => {
  await setStep("T4", "done");
  await setStep("T6", "needs_agent");
  const before = await balanceOf(ops.treasury);
  await watchGas(ops, signal);
  expect(await balanceOf(ops.treasury)).toBe(before);
  expect(ops.alarms).toEqual([{
    code: "LOW_GAS", message: "the publisher and the attester will run out of gas, and nothing is sent while a step of the launch needs attention",
  }]);
});

it("asks for more when the Treasury is empty, in the same alarm for every price", async () => {
  await setStep("T4", "done");
  await chain.client.setBalance({ address: ops.treasury, value: 0n });
  const alert = vi.fn();
  for (const factor of [1n, 1n, 2n]) {
    const client = lying(chain.reader, { getGasPrice: async () => factor * (await chain.reader.getGasPrice()) });
    await createGasWatch({ ...ops, client, alert })(signal);
  }
  const alarms = alert.mock.calls as Parameters<TestOps["alert"]>[];
  const [first, second, dearer] = alarms.map(([, message]) => message);
  expect(first).toMatch(new RegExp(`^the publisher and the attester will run out of gas\\. Send [\\d.]+ ETH to ${ops.treasury}$`));
  expect(second).toBe(first);
  expect(dearer).not.toBe(first);
  expect(new Set(alarms.map(([, , , about]) => about))).toEqual(new Set(["the publisher and the attester with an empty Treasury"]));
});
