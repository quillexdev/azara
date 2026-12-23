// What the autopilot believes about the other services before it does something for good.
import { createReader } from "@azara/chain/clients";
import { attesterHeartbeats, heartbeats } from "@azara/db/schema";
import type { HeartbeatDetail } from "@azara/db";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { openTestOps } from "../testing/environment.ts";
import type { TestOps } from "../testing/environment.ts";
import { startServer } from "../testing/server.ts";
import type { Answer, TestServer } from "../testing/server.ts";
import { COMMIT, newAddress } from "../testing/setup.ts";
import { awaitServices, createPulseWatch, requireOperators } from "./services.ts";
import { NeedsAgent } from "./steps.ts";

const { signal } = new AbortController();

let database: TestDatabase;
let builds: ContractBuilds;
let api: TestServer;
let answer: Answer;
let ops: TestOps;
let notes: string[];

beforeAll(async () => {
  builds = buildContracts();
  database = await createTestDatabase(inject("postgresPort"));
  api = await startServer(() => answer);
});
afterAll(async () => {
  api.stop();
  await database.drop();
});
beforeEach(async () => {
  const client = createReader({ chainId: 46_630, urls: ["http://127.0.0.1:9"] });
  ops = openTestOps({ appEnv: "staging", client, database: database.app, builds, doors: { api: api.url } });
  notes = [];
  await database.app.db.delete(heartbeats);
  await database.attester.db.delete(attesterHeartbeats);
});

const beat = async (service: string, detail: HeartbeatDetail, version = COMMIT, at = new Date()) => {
  const [db, table] = service === "attester" ? [database.attester.db, attesterHeartbeats] as const : [database.app.db, heartbeats] as const;
  await db.insert(table).values({ service, version, detail, at }).onConflictDoUpdate({ target: table.service, set: { version, detail, at } });
};
/** Asks for a moment only, so that the last reason to wait becomes the error. */
const waiting = () => ({ note: (message: string) => {
  notes.push(message);
  return Promise.resolve();
}, signal, everyMs: 10, limitMs: 30 });

describe("a service that has fallen silent", () => {
  const HOUR = 3_600_000;
  const all = ["api", "indexer", "publisher", "attester"];

  it("raises an alarm", async () => {
    for (const name of all) await beat(name, { state: "working" });
    await createPulseWatch(ops, 0)();
    expect(ops.alarms).toHaveLength(4); // with no patience at all, everybody is late
    ops.alarms.length = 0;

    const watch = createPulseWatch(ops, 50);
    await beat("publisher", { state: "working" }, COMMIT, new Date(Date.now() - HOUR));
    await watch();
    expect(ops.alarms).toEqual([]); // everything may have been stopped until just now
    await new Promise((resolve) => setTimeout(resolve, 60));
    for (const name of ["api", "indexer"]) await beat(name, { state: "working" }, COMMIT, new Date(Date.now() + HOUR));
    await database.attester.db.delete(attesterHeartbeats);
    await watch();
    expect(ops.alarms.map(({ code, message }) => [code, message])).toEqual([
      ["TASK_FAILING", "the publisher has given no sign of life for a quarter of an hour"],
      ["TASK_FAILING", "the attester has given no sign of life for a quarter of an hour"],
    ]);
  });
});

describe("before the factory names both operators for good", () => {
  const ask = () => requireOperators(ops, waiting());
  const both = async () => {
    await beat("publisher", { state: "working", wallet: ops.operators.publisher });
    await beat("attester", { state: "working", wallet: ops.operators.attester });
  };

  it("believes them when they hold the keys", async () => {
    await both();
    await ask();
    expect(notes).toEqual([]);
  });

  it("stops at once when one of them has another key", async () => {
    await both();
    const wallet = newAddress();
    await beat("attester", { state: "working", wallet });
    const refused = ask();
    await expect(refused).rejects.toBeInstanceOf(NeedsAgent);
    await expect(refused).rejects.toThrow(`The attester signs with ${wallet}, but the factory would get ${ops.operators.attester}.`);
  });

  it("waits for one that is silent, old, or has only just started", async () => {
    await expect(ask()).rejects.toThrow("This took too long. Waiting, because the publisher has not started yet.");
    await both();
    await beat("publisher", { state: "awaiting_contracts" });
    await expect(ask()).rejects.toThrow("Waiting, because the publisher has not said yet which wallet it uses.");
    await both();
    await beat("attester", { state: "working", wallet: ops.operators.attester }, "another version");
    await expect(ask()).rejects.toThrow("Waiting, because the attester runs another version.");
    await beat("attester", { state: "working", wallet: ops.operators.attester }, COMMIT, new Date(Date.now() - 300_000));
    await expect(ask()).rejects.toThrow("Waiting, because the attester has been silent for 5 minutes.");
    expect(notes).toHaveLength(4);
  });
});

it("waits until every service has noticed the contracts", async () => {
  const ask = () => awaitServices(ops, waiting());
  answer = { status: 503, body: {} };
  for (const service of ["indexer", "publisher", "attester"]) await beat(service, { state: service === "attester" ? "awaiting_contracts" : "working" });
  await expect(ask()).rejects.toThrow("Waiting, because the attester has not noticed the contracts yet.");
  await beat("attester", { state: "working" });
  await expect(ask()).rejects.toThrow("Trying again after a problem: the API answered with 503");
  const config = {
    env: "staging", chainId: 46_630, factory: ops.config.factory, contractsReady: false, siteOpen: false, notice: null, explorerUrl: null, operators: null, assets: [], periods: [],
    limits: Object.fromEntries([
      "roleDelay", "staleAfter", "minReviewPeriod", "maxReviewPeriod", "minClaimWindow", "maxClaimWindow", "startRange", "maxShares", "maxExcluded", "maxTransfers", "maxRecipients",
    ].map((name) => [name, 1])),
    version: "1.0.0", commit: "another version",
  };
  answer = { body: config };
  await expect(ask()).rejects.toThrow("Waiting, because the API runs another version.");
  answer = { body: { ...config, commit: COMMIT } };
  await expect(ask()).rejects.toThrow("Waiting, because the API doesn't know the contracts yet.");
  answer = { body: { ...config, commit: COMMIT, contractsReady: true } };
  await ask();
});
