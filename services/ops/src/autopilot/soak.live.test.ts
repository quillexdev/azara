// What the watch over the three test distributors makes of the things that can happen in 72 hours.
// The rows are written by hand, as the other services would leave them.
import { createReader } from "@azara/chain/clients";
import { chainHead, distributors, epochJobs, epochs, opsRuns } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it, vi } from "vitest";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { openTestOps } from "../testing/environment.ts";
import type { TestOps } from "../testing/environment.ts";
import { COMMIT, newAddress } from "../testing/setup.ts";
import { paceOf } from "./pace.ts";
import { watchTestNetwork } from "./soak.ts";
import { NeedsAgent } from "./steps.ts";

const HASH: Hex = `0x${"11".repeat(32)}`;
const HOUR = 3_600;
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
  for (const table of [epochJobs, epochs, distributors, opsRuns, chainHead]) await db.delete(table);
  ops = openTestOps({ appEnv: "staging", client: createReader({ chainId: 46_630, urls: ["http://127.0.0.1:9"] }), database: database.app, builds });
  stop = new AbortController();
  three = [newAddress(), newAddress(), newAddress()];
  detail = {};
  const [publisher, attester] = [ops.operators.publisher, ops.operators.attester];
  await db.insert(distributors).values(three.map((address) => ({
    address, factory: ops.config.factory, owner: ops.treasury, asset: ZERO_ADDRESS, publisher, attester, policyHash: HASH, reviewPeriod: 120n, claimWindow: 10_800n,
    roleDelay: 600n, staleAfter: 1_800n, startAt: 0n, nextPeriodStart: 0n, createdBlock: 1n, createdTx: HASH, createdTime: 0n,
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
  detail.watch = { since: 1_000 * secondsAgo(hours), distributors: three };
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
const watch = () => {
  const progress = { detail, note: (change: object) => {
    Object.assign(detail, change);
    return Promise.resolve();
  } };
  const watching = watchTestNetwork(ops, progress, stop.signal, pace);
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
  ["the attester has rejected an epoch", () => ops.db.insert(epochs).values({ ...epochOf(three[2], 99, 1), status: "cancelled", cancelledAs: "attester", claimableAt: null }),
    /^Epoch 99 of 0x[0-9a-f]{40} was cancelled by its attester\.$/],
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

it("goes on when a proposal came to nothing because nobody answered in time", async () => {
  await pretend(73);
  await ops.db.insert(epochs).values({ ...epochOf(three[0], 99, 1), status: "cancelled", cancelledAs: "publisher", claimableAt: null });
  await expect(watch()).resolves.toMatch(/^Three test distributors opened 108 epochs in 73 hours\./);
});
