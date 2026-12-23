// What the watch over the three test distributors makes of the things that can happen in 72 hours.
// The rows are written by hand, as the other services would leave them.
import { createReader } from "@azara/chain/clients";
import { startChain } from "@azara/chain/testing/anvil";
import type { CancelledAs } from "@azara/db";
import { chainHead, distributors, epochJobs, epochs, opsRuns, reviews } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { hashPolicy, parsePolicy, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { encodeAbiParameters, erc20Abi, keccak256, toHex } from "viem";
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it, vi } from "vitest";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { deployFactory, deployTestAssets } from "../contracts/deploy.ts";
import { planContracts } from "../contracts/plan.ts";
import { openTestOps } from "../testing/environment.ts";
import type { TestOps } from "../testing/environment.ts";
import { startServer } from "../testing/server.ts";
import { COMMIT, ETHER, newAddress } from "../testing/setup.ts";
import { paceOf } from "./pace.ts";
import { watchTestNetwork } from "./soak.ts";
import { NeedsAgent } from "./steps.ts";

const HASH: Hex = `0x${"11".repeat(32)}`;
const HOUR = 3_600;
const STALE_AFTER = 1_800n;
const pace = { ...paceOf("staging", null), balanceMs: 10 };

let database: TestDatabase;
let builds: ContractBuilds;
let ops: TestOps;
let stop: AbortController;
/** What the step remembers, as /launch shows it. */
let detail: { [key: string]: unknown; message?: string; endsAt?: number };
let three: [Address, Address, Address];

beforeAll(async () => {
  builds = buildContracts();
  database = await createTestDatabase(inject("postgresPort"));
});
afterAll(async () => {
  await database.drop();
});
beforeEach(async () => {
  const { app: { db } } = database;
  await database.attester.db.delete(reviews);
  for (const table of [epochJobs, epochs, distributors, opsRuns, chainHead]) await db.delete(table);
  ops = openTestOps({ appEnv: "staging", client: createReader({ chainId: 46_630, urls: ["http://127.0.0.1:9"] }), database: database.app, builds });
  stop = new AbortController();
  three = [newAddress(), newAddress(), newAddress()];
  detail = {};
  const [publisher, attester] = [ops.operators.publisher, ops.operators.attester];
  await db.insert(distributors).values(three.map((address) => ({
    address, factory: ops.config.factory, owner: ops.treasury, asset: ZERO_ADDRESS, publisher, attester, policyHash: HASH, reviewPeriod: 120n, claimWindow: 10_800n,
    roleDelay: 600n, staleAfter: STALE_AFTER, startAt: 0n, nextPeriodStart: 0n, createdBlock: 1n, createdTx: HASH, createdTime: 0n,
  })));
});
afterEach(() => {
  stop.abort(new Error("the test is over"));
});

const secondsAgo = (hours: number) => Math.floor(Date.now() / 1_000 - hours * HOUR);
const hoursAgo = (hours: number) => new Date(1_000 * secondsAgo(hours));

/** The watch began so many hours ago. Since then, all three have opened an epoch every two hours, and every hour was compared. */
const pretend = async (hours: number) => {
  const { db } = ops;
  detail.watch = { since: 1_000 * secondsAgo(hours), distributors: three, dollars: three[2] };
  await db.insert(chainHead).values({ latestBlock: 9n, latestTime: BigInt(secondsAgo(0)), safeBlock: 9n, safeTime: BigInt(secondsAgo(0)) });
  const times = Array.from({ length: hours }, (_, i) => hours - i - 1);
  await db.insert(opsRuns).values(times.map((ago) => ({
    command: "drift-check", commit: COMMIT, passed: true, summary: { differences: [] }, startedAt: hoursAgo(ago), finishedAt: hoursAgo(ago),
  })));
  await db.insert(epochs).values(three.flatMap((distributor) => times.filter((ago) => ago % 2 === 1).map((ago, i) => epochOf(distributor, i + 1, ago))));
};
const epochOf = (distributor: Address, id: number, ago: number) => ({
  distributor, id, publisher: ops.operators.publisher, status: "review" as const, root: HASH, dataHash: HASH, policyHash: HASH, dataUri: "", pool: 7n, total: 7n,
  recipients: 5n, periodStart: 0n, periodEnd: 1n, startBlock: 0n, endBlock: 1n, proposedBlock: 2n, proposedAt: 0n, claimableAt: BigInt(secondsAgo(ago)), expiresAt: 10n ** 12n, proposeTx: HASH,
});
/** A proposal that is still being checked. */
const proposalOf = (distributor: Address, id: number) => ({ ...epochOf(distributor, id, 1), status: "proposed" as const, claimableAt: null, expiresAt: null });
/** One that was cancelled by then. When nothing else is said, nobody had answered it in time. */
const cancelledBy = (cancelledAs: CancelledAs, distributor: Address, id: number) => ({
  ...proposalOf(distributor, id), status: "cancelled" as const, cancelledAs, cancelledAt: STALE_AFTER + 1n,
});
const watch = (at = pace) => {
  const progress = { detail, note: (change: object) => {
    Object.assign(detail, change);
    return Promise.resolve();
  } };
  const watching = watchTestNetwork(ops, progress, stop.signal, at);
  watching.catch(() => undefined); // most tests end before it does
  return watching;
};
/** The three can't be used any more, and the next try needs new ones. */
const expectNewStart = () => {
  expect(detail).toMatchObject({ round: 2, watch: undefined, endsAt: undefined });
};

it("is over after 72 hours in which nothing went wrong", async () => {
  await pretend(73);
  await expect(watch()).resolves.toBe("Three test distributors opened 108 epochs in 73 hours. None was stopped, and 73 comparisons with the chain found no difference.");
});

it("says how long it will still take, and counts no hour in which nobody looked", async () => {
  await pretend(40);
  // The autopilot was away for ten hours, and the RPC for one.
  await ops.db.delete(opsRuns);
  const looks = Array.from({ length: 40 }, (_, i) => 39 - i).filter((ago) => ago < 20 || ago >= 30);
  await ops.db.insert(opsRuns).values(looks.map((ago) => ({
    command: "drift-check", commit: COMMIT, passed: ago !== 10, summary: ago === 10 ? { error: "no answer" } : { differences: [] }, startedAt: hoursAgo(ago), finishedAt: hoursAgo(ago),
  })));
  void watch();
  await vi.waitFor(() => {
    expect(detail.message).toBe("Three test distributors pay out on their own. So far they have opened 60 epochs.");
  }, 5_000);
  // Eleven hours don't count: the ten, and the one until the next look.
  const left = ((detail.endsAt ?? 0) - Date.now() / 1_000) / HOUR;
  expect(left).toBeGreaterThan(72 - 40 + 11 - 0.1);
  expect(left).toBeLessThan(72 - 40 + 11 + 0.1);
});

it.each<[string, () => Promise<unknown>, RegExp]>([
  ["an epoch is held", () => ops.db.insert(epochJobs).values({ distributor: three[1], periodStart: 1n, state: "held", lastErrorCode: "RECONCILIATION_FAILED", lastError: "the balances don't add up" }),
    /^The next epoch of 0x[0-9a-f]{40} was held: the balances don't add up$/],
  ["the attester has rejected an epoch", () => ops.db.insert(epochs).values(cancelledBy("attester", three[2], 99)),
    /^Epoch 99 of 0x[0-9a-f]{40} was cancelled by its attester\.$/],
  ["the publisher has cancelled a proposal that still had time", () => ops.db.insert(epochs).values({ ...cancelledBy("publisher", three[0], 99), cancelledAt: STALE_AFTER }),
    /^Epoch 99 of 0x[0-9a-f]{40} was cancelled by its publisher\.$/],
  ["the publisher has cancelled an epoch that was confirmed", () => ops.db.insert(epochs).values({ ...cancelledBy("publisher", three[0], 99), attestTx: HASH, claimableAt: 10n ** 12n }),
    /^Epoch 99 of 0x[0-9a-f]{40} was cancelled by its publisher\.$/],
  ["the database differed from the chain", () => ops.db.insert(opsRuns).values({ command: "drift-check", commit: COMMIT, passed: false, summary: { differences: [{ field: "reserved" }] } }),
    /^The database differed from the contracts\.$/],
])("stops when %s, however much of the time is over", async (_, happen, message) => {
  await pretend(73);
  await happen();
  const watching = watch();
  await expect(watching).rejects.toBeInstanceOf(NeedsAgent);
  await expect(watching).rejects.toThrow(message);
  expectNewStart();
});

it("stops when one of them no longer pays", async () => {
  await pretend(40);
  await ops.db.delete(epochs);
  await ops.db.insert(epochs).values(three.flatMap((distributor, i) => [epochOf(distributor, 1, 30), epochOf(distributor, 2, i === 1 ? 13 : 3)]));
  await expect(watch()).rejects.toThrow(`${three[1]} has not opened an epoch for 13 hours.`);
  expectNewStart();
});

const replaced = (which: string) =>
  `Three test distributors opened 108 epochs in 73 hours. ${which} replaced, because nobody answered in time or money arrived at the last moment. ` +
  "None was stopped for another reason, and 73 comparisons with the chain found no difference.";

it("goes on when the attester has stopped an epoch only because of money that came right before it", async () => {
  await pretend(73);
  await ops.db.insert(epochs).values([cancelledBy("attester", three[1], 99), proposalOf(three[1], 100)]);
  const checks = [{ id: "A8", passed: false, detail: "The pool is 7, and should be at least 8." }, { id: "A9", passed: true, detail: "" }];
  await database.attester.db.insert(reviews).values({
    distributor: three[1], epochId: 99, dataHash: HASH, proposal: "", attempt: 1, verdict: "cancelled", checks, engineSha256: "",
  });
  await expect(watch()).resolves.toBe(replaced("1 proposal was"));
});

it("goes on when a proposal came to nothing because nobody answered in time, whoever has cancelled it", async () => {
  await pretend(73);
  await ops.db.insert(epochs).values([cancelledBy("publisher", three[0], 99), cancelledBy("anyone", three[0], 100), proposalOf(three[0], 101)]);
  await expect(watch()).resolves.toBe(replaced("2 proposals were"));
});

it("is not over while a proposal that came to nothing has no successor", async () => {
  await pretend(73);
  await ops.db.insert(epochs).values(cancelledBy("publisher", three[0], 99));
  vi.spyOn(ops.client, "readContract").mockResolvedValue(1_000_003n); // nobody has claimed any test dollars
  const watching = watch();
  await vi.waitFor(() => {
    expect(detail.message).toBe("Three test distributors pay out on their own. So far they have opened 108 epochs.");
  }, 5_000);
  await ops.db.insert(epochs).values(proposalOf(three[0], 100));
  await expect(watching).resolves.toBe(replaced("1 proposal was"));
});

it("can't run dry, although anybody can claim for the recipients", async () => {
  const chain = await startChain(Math.floor(Date.now() / 1_000));
  const policies: Policy[] = [];
  const api = await startServer((_, body) => {
    const policy = parsePolicy(JSON.parse(body));
    policies.push(policy);
    return { body: { policyHash: hashPolicy(policy) } };
  });
  try {
    ops = openTestOps({ appEnv: "staging", client: chain.reader, database: database.app, builds, doors: { api: api.url } });
    await chain.client.setBalance({ address: ops.treasury, value: ETHER });
    await chain.client.mine({ blocks: 60 }); // the fee of a new chain falls for a while
    await ops.withTreasury(stop.signal, async (context) => {
      await deployFactory(context);
      await deployTestAssets(context);
    });
    void watch({ ...pace, pollMs: 50 });
    const { distributors: created, dollars } = await vi.waitFor(() => {
      expect(detail.watch).toBeDefined();
      return detail.watch as { distributors: Address[]; dollars: Address };
    }, 60_000);
    const available = () => Promise.all(created.map((address) => chain.client.readContract({ abi: distributorAbi, address, functionName: "available" })));
    expect(await available()).toEqual([100_000_000_000_007n, 100_000_000_000_007n, 1_000_003n]);
    expect(policies.map(({ mode, asset }) => [mode, asset === ZERO_ADDRESS])).toEqual([["fixed-split", true], ["holders-twab", true], ["fixed-split", false]]);

    // Nobody can claim ETH for somebody who refuses it.
    const [, dollar, token] = planContracts("staging", ops.treasury).map(({ address }) => address) as [Address, Address, Address];
    const holders = await chain.client.getContractEvents({ abi: erc20Abi, address: token, eventName: "Transfer", fromBlock: 0n, strict: true });
    const recipients = [...policies.flatMap((policy) => (policy.mode === "fixed-split" ? policy.shares.map(({ account }) => account) : [])), ...holders.map(({ args }) => args.to)];
    expect(new Set(recipients.map((account) => account.toLowerCase())).size).toBe(3);
    for (const account of recipients) await expect(chain.send(7, account, "0x", 1n), account).rejects.toThrow();

    // Somebody has claimed most of the dollars. The first variable of the token is the table of balances.
    const row = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [dollars, 0n]));
    await chain.client.setStorageAt({ address: dollar, index: row, value: toHex(3n, { size: 32 }) });
    expect((await available())[2]).toBe(3n);
    await vi.waitFor(async () => {
      expect((await available())[2]).toBe(1_000_003n);
    }, 30_000);
  } finally {
    stop.abort(new Error("the test is over"));
    api.stop();
    chain.stop();
  }
}, 120_000);
