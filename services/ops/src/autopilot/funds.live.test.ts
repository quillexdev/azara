// Waiting for the owner's money, with a chain whose price of gas moves.
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { readSetting, writeSetting } from "@azara/db";
import { settings } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { deployFactory } from "../contracts/deploy.ts";
import { openTestOps } from "../testing/environment.ts";
import type { TestOps } from "../testing/environment.ts";
import { COMMIT, log, lying, newAddress } from "../testing/setup.ts";
import { hideFunding, waitForFunds } from "./funds.ts";
import type { FundsOptions } from "./funds.ts";
import { GATE_ITEMS } from "./gate.ts";
import { launchMainnet } from "./mainnet.ts";
import { paceOf } from "./pace.ts";
import { createRunner, NeedsAgent, openSteps, readStep } from "./steps.ts";
import { TOOLS } from "./tools.ts";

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
/** Ends the process that waits, for the one after it. */
const end = async (waiting: Promise<string>) => {
  stop.abort(new Error("stopped"));
  await expect(waiting).rejects.toThrow("stopped");
  stop = new AbortController();
};
/** What /launch may show of it. */
const funding = async () => {
  const known = await readSetting(ops.db, "funding");
  return known?.isHidden === true ? null : known;
};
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
const untilHidden = () => vi.waitFor(async () => {
  expect(await funding()).toBeNull();
}, 5_000);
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

it("keeps the amount although the next server does not know of the money yet", async () => {
  const before = wait();
  await untilSeen();
  const asked = await required();
  await pay(asked);
  await expect(before).resolves.toMatch(/ arrived\.$/);
  await setPrice(9n);
  // The step after it looks once more, only a moment later.
  let looks = 0;
  const { reader } = chain;
  ops = { ...ops, client: lying(reader, { getBalance: (args) => (++looks === 1 ? Promise.resolve(0n) : reader.getBalance(args)) }) };
  const waiting = wait();
  await vi.waitFor(() => {
    expect(looks).toBeGreaterThan(1);
  }, 5_000);
  expect(await required()).toBe(asked);
  await expect(waiting).resolves.toMatch(/ arrived\.$/);
});

it("takes the address and the amount back when nobody should pay any more", async () => {
  let reason: string | null = null;
  void wait({ whyNot: () => Promise.resolve(reason) });
  await untilSeen();
  reason = "The test network runs another version.";
  await untilHidden();
  await vi.waitFor(() => {
    expect(messages.at(-1)).toBe(reason);
  }, 5_000);
  // Money that arrives now starts nothing.
  await pay(10n ** 20n);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(await funding()).toBeNull();
  reason = null;
  await untilSeen();
  expect((await funding())?.balanceWei).toBe(String(10n ** 20n));
});

it("asks for the same amount again after a time in which nobody should pay, once a part of it is there", async () => {
  let reason: string | null = null;
  const waiting = wait({ whyNot: () => Promise.resolve(reason) });
  await untilSeen();
  const asked = await required();
  await pay(asked - 1n);
  await untilSeen();
  reason = "The test network has not answered for a while.";
  await untilHidden();
  await setPrice(9n);
  vi.setSystemTime(Date.now() + 2 * HOUR);
  reason = null;
  await untilSeen();
  expect(await funding()).toMatchObject({ address: ops.treasury, requiredWei: String(asked), balanceWei: String(asked - 1n) });
  expect(messages.at(-1)).toMatch(/ arrived\. 0\.000000000000000001 testnet ETH is missing\.$/);
  await pay(asked);
  await expect(waiting).resolves.toMatch(/ arrived\.$/);
  expect(await required()).toBe(asked);
});

it("still knows the amount in a new release, although all of the money came while nobody should pay", async () => {
  const before = wait();
  await untilSeen();
  const asked = await required();
  await end(before);
  // The first step of every release does this until the test network has passed.
  await hideFunding(ops);
  await hideFunding(ops);
  expect(await funding()).toBeNull();
  await pay(asked);
  await setPrice(9n);
  vi.setSystemTime(Date.now() + 72 * HOUR);
  const waiting = wait();
  await untilSeen();
  expect(await funding()).toMatchObject({ requiredWei: String(asked), balanceWei: String(asked) });
  await expect(waiting).resolves.toMatch(/ arrived\.$/);
});

it("computes the amount again as long as nobody has paid, and always for another Treasury", async () => {
  const first = wait();
  await untilSeen();
  const asked = await funding();
  const former = BigInt(asked?.requiredWei ?? 0);
  await end(first);
  await hideFunding(ops);
  await setPrice(9n);
  const second = wait();
  await untilSeen();
  expect(await required()).toBeGreaterThan(former);
  await end(second);

  if (asked !== null) await writeSetting(ops.db, "funding", { ...asked, address: newAddress() });
  await pay(1n);
  void wait();
  await untilSeen();
  expect(await funding()).toMatchObject({ address: ops.treasury, balanceWei: "1" });
  expect(await required()).toBeGreaterThan(former);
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

describe("while something is away", () => {
  it("uses up no try of the step that creates the factory", async () => {
    const { db } = ops;
    let failures = 0;
    let isAway = true;
    const client = lying(chain.reader, { getCode: async (args) => {
      if (!isAway) return await chain.reader.getCode(args);
      failures++;
      throw new Error("the RPC is away");
    } });
    const mainnet = openTestOps({ appEnv: "production", client, database: database.app, builds });
    await openSteps(db, ["M3"], { commit: COMMIT, factory: mainnet.config.factory }, false);
    const work = createRunner({ db, log, alert: mainnet.alert, signal: stop.signal, retryMs: 10 });
    const pace = { ...paceOf("production", null), balanceMs: 10, pollMs: 10 };
    // Both steps before it are done, and it begins with the same wait as the second one.
    launchMainnet(mainnet, pace, TOOLS, async (step) => {
      if (step.id === "M3") await work(step);
    }).catch(() => undefined);
    const untilNoted = (state: string, message: string) => vi.waitFor(async () => {
      expect(await readStep(db, "M3")).toMatchObject({ state, attempt: 0, detail: { message } });
    }, 5_000);

    await vi.waitFor(async () => {
      expect(await readStep(db, "M3")).toMatchObject({ state: "waiting", attempt: 0, detail: { message: "Trying again after a problem: the RPC is away" } });
      expect(failures).toBeGreaterThan(5);
    }, 5_000);
    isAway = false;
    await untilNoted("waiting", "The test network has not answered yet.");
    const now = Math.floor(Date.now() / 1_000);
    const gate = { passed: true, checkedAt: now, items: GATE_ITEMS.map((item) => ({ ...item, passed: true, detail: "" })) };
    await writeSetting(db, "peer", { env: "staging", commit: COMMIT, gate, funding: null, siteOpen: true, steps: [], receivedAt: now });
    await chain.client.setBalance({ address: mainnet.treasury, value: 10n ** 20n });
    await untilNoted("running", "Waiting, because the publisher has not started yet.");
    expect(mainnet.alarms).toEqual([]);
  });

  it("goes on although it can't even say so, because the database is what is away", async () => {
    let notes = 0;
    const note = () => (++notes < 5 ? Promise.reject(new Error("the database is away")) : Promise.resolve());
    const waiting = waitForFunds(ops, { detail: {}, note }, stop.signal, { everyMs: 10 });
    waiting.catch(() => undefined);
    await vi.waitFor(() => {
      expect(notes).toBeGreaterThan(5);
    }, 5_000);
    await pay(await required());
    await expect(waiting).resolves.toMatch(/ arrived\.$/);
  });

  it("computes the amount once more when it could not be stored", async () => {
    const before = wait();
    await untilSeen();
    const former = await required();
    await end(before);
    await setPrice(9n);
    const storing = vi.spyOn(ops.db, "insert").mockImplementationOnce(() => {
      throw new Error("the database is away");
    });
    void wait();
    await untilSeen();
    storing.mockRestore();
    expect(messages).toContain("Trying again after a problem: the database is away");
    expect(await required()).toBeGreaterThan(former);
  });

  it("ends when no other look can help", async () => {
    await expect(wait({ whyNot: () => Promise.reject(new NeedsAgent("Somebody has to look at this.")) })).rejects.toBeInstanceOf(NeedsAgent);
  });
});
