// Waiting for the owner's money, with a chain whose price of gas moves.
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { readSetting } from "@azara/db";
import { settings } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it, vi } from "vitest";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { deployFactory } from "../contracts/deploy.ts";
import { openTestOps } from "../testing/environment.ts";
import type { TestOps } from "../testing/environment.ts";
import { waitForFunds } from "./funds.ts";
import type { FundsOptions } from "./funds.ts";

const HOUR = 3_600_000;
const GWEI = 10n ** 9n;

let chain: TestChain;
let database: TestDatabase;
let builds: ContractBuilds;
let ops: TestOps;
let stop: AbortController;
let messages: string[];

beforeAll(async () => {
  builds = buildContracts();
  [chain, database] = await Promise.all([startChain(), createTestDatabase(inject("postgresPort"))]);
});
afterAll(async () => {
  chain.stop();
  await database.drop();
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date() });
  ops = openTestOps({ appEnv: "rehearsal", client: chain.reader, database: database.app, builds });
  await ops.db.delete(settings);
  await setPrice(2n);
  stop = new AbortController();
  messages = [];
});
afterEach(() => {
  stop.abort(new Error("the test is over"));
  vi.useRealTimers();
});

/** Every empty block makes gas a little cheaper, so nobody may mine one after this. */
const setPrice = async (gwei: bigint) => {
  await chain.client.setNextBlockBaseFeePerGas({ baseFeePerGas: gwei * GWEI });
  await chain.client.mine({ blocks: 1 });
};
const wait = (options: Partial<FundsOptions> = {}) => {
  const progress = { detail: {}, note: ({ message = "" }) => {
    if (messages.at(-1) !== message) messages.push(message);
    return Promise.resolve();
  } };
  const waiting = waitForFunds(ops, progress, stop.signal, { everyMs: 10, ...options });
  waiting.catch(() => undefined); // most tests end before it does
  return waiting;
};
const funding = () => readSetting(ops.db, "funding");
const required = async () => BigInt((await funding())?.requiredWei ?? 0);
const sumOfCosts = async () => Object.values((await funding())?.costs ?? {}).reduce((sum, part) => sum + BigInt(part), 0n);
/** Until it has looked again. The time in the setting is the only thing that always changes. */
const untilSeen = async () => {
  vi.setSystemTime(Date.now() + 1_000);
  const seen = Math.floor(Date.now() / 1_000);
  await vi.waitFor(async () => {
    expect((await funding())?.checkedAt).toBeGreaterThanOrEqual(seen);
  }, 5_000);
};
const pay = (value: bigint) => chain.client.setBalance({ address: ops.treasury, value });

it("follows the price of gas every hour, until the first money arrives", async () => {
  const waiting = wait();
  await untilSeen();
  const first = await required();
  expect(await funding()).toMatchObject({ address: ops.treasury, balanceWei: "0" });
  expect(await sumOfCosts()).toBe(first);
  expect(messages).toEqual([expect.stringMatching(/^Waiting for [\d.]+ testnet ETH\.$/)]);

  await setPrice(4n);
  await untilSeen();
  expect(await required()).toBe(first);
  vi.setSystemTime(Date.now() + HOUR);
  await untilSeen();
  const second = await required();
  expect(second).toBeGreaterThan(first);
  expect(await sumOfCosts()).toBe(second);

  // Whoever has read an amount and sends it in two parts must not find another one afterwards.
  await pay(second - 1n);
  await setPrice(8n);
  vi.setSystemTime(Date.now() + HOUR);
  await untilSeen();
  expect(await required()).toBe(second);
  expect(messages.at(-1)).toMatch(/ arrived\. 0\.000000000000000001 testnet ETH is missing\.$/);
  await pay(second);
  await expect(waiting).resolves.toMatch(/^[\d.]+ testnet ETH arrived\.$/);
  expect((await funding())?.balanceWei).toBe(String(second));
});

it("goes on with the amount that a process before it has asked for", async () => {
  void wait();
  await untilSeen();
  const asked = await required();
  stop.abort(new Error("stopped"));
  await pay(asked);
  await setPrice(9n);
  stop = new AbortController();
  await expect(wait()).resolves.toMatch(/ arrived\.$/);
  expect(await required()).toBe(asked);
});

it("takes the address and the amount back when nobody should pay any more", async () => {
  let reason: string | null = null;
  void wait({ whyNot: () => Promise.resolve(reason) });
  await untilSeen();
  reason = "The test network runs another version.";
  await vi.waitFor(async () => {
    expect(await funding()).toBeNull();
  }, 5_000);
  expect(messages.at(-1)).toBe(reason);
  // Money that arrives now starts nothing.
  await pay(10n ** 20n);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(await funding()).toBeNull();
  reason = null;
  await untilSeen();
  expect((await funding())?.balanceWei).toBe(String(10n ** 20n));
});

it("needs nothing more once the contracts exist", async () => {
  vi.useRealTimers(); // a deployment waits for its block
  await pay(10n ** 20n);
  await ops.withTreasury(stop.signal, deployFactory);
  await pay(1n);
  // A new release may have to mend a later step, long before the test network has passed again.
  await expect(wait({ whyNot: () => Promise.resolve("The test network runs another version.") })).resolves.toBe("The contracts exist already.");
  expect((await funding())?.balanceWei).toBe("1");
});
