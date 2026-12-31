import { ISSUER } from "@azara/chain/testing/azara";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { attesterHeartbeats, chainHead, epochJobs, factories, heartbeats, opsRuns } from "@azara/db/schema";
import { distributorAbi } from "@azara/protocol/abi";
import { statusResponse } from "@azara/protocol/api";
import type { Verdict } from "@azara/protocol/api";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import bundled from "../../../../engine/verdict.json" with { type: "json" };
import { COMMIT, createWorld, fixed, get, PERIOD } from "../testing/world.ts";
import type { World } from "../testing/world.ts";

const verdict: Verdict = {
  level: "rattle-safe", engineSha256: "ab".repeat(32), sourceCommit: COMMIT, rattleCommit: "cd".repeat(20), axioms: ["propext"],
  provedAt: "2026-12-01T00:00:00Z", properties: [{ id: "P1", statement: "No byte outside the input is read.", status: "proved" }],
};

let chain: TestChain;
let world: World;

beforeAll(async () => {
  chain = await startChain();
  world = await createWorld(chain);
  await world.index();
});
afterAll(async () => {
  await world.database.drop();
  chain.stop();
});
beforeEach(async () => {
  await world.db.delete(heartbeats);
  await world.database.attester.db.delete(attesterHeartbeats);
  await setLag(0);
});

const read = (app = world.app) => get(app, statusResponse, "/v1/status");
/** The clock of the test chain stands still, so the age of its newest block is set by hand. */
const setLag = (seconds: number) =>
  world.db.update(chainHead).set({ latestTime: sql`floor(extract(epoch from now()))::bigint - ${seconds}` });

async function beat(service: "indexer" | "publisher" | "attester", age = 0, detail: Record<string, unknown> = {}) {
  const values = { service, version: "1234567", detail: { state: "working" as const, ...detail }, at: sql`now() - make_interval(secs => ${age})` };
  if (service === "attester") await world.database.attester.db.insert(attesterHeartbeats).values(values);
  else await world.db.insert(heartbeats).values(values);
}

describe("the state of the services", () => {
  it("is good while all of them give signs of life", async () => {
    await beat("indexer", 170);
    await beat("publisher");
    await beat("attester");
    const status = await read();
    expect(status).toMatchObject({ overall: "operational", contractsReady: true, chainId: 46_630, heldEpochs: 0 });
    expect(status.services.map(({ name, state }) => [name, state])).toEqual([["api", "ok"], ["indexer", "ok"], ["publisher", "ok"], ["attester", "ok"]]);
    expect(status.services.map(({ version }) => version)).toEqual([COMMIT, "1234567", "1234567", "1234567"]);
    const now = Date.now() / 1_000;
    expect(Math.abs((status.services[1]?.lastSeen ?? 0) - (now - 170))).toBeLessThan(10);
    expect(status.indexerLagSeconds).toBeLessThan(10);
    expect(BigInt(status.latestBlock)).toBe(await chain.client.getBlockNumber());
  });

  it("follows the one that is worst off", async () => {
    await beat("indexer");
    await beat("publisher", 185);
    await beat("attester", 0, { state: "awaiting_contracts" });
    const late = await read();
    expect(late.overall).toBe("delayed");
    expect(late.services.map(({ state }) => state)).toEqual(["ok", "ok", "delayed", "waiting"]);

    await world.db.update(heartbeats).set({ at: sql`now() - interval '905 seconds'` });
    expect((await read()).overall).toBe("down");
  });

  it("is no problem while everything waits for the contracts", async () => {
    for (const service of ["indexer", "publisher", "attester"] as const) await beat(service, 0, { state: "awaiting_contracts" });
    const status = await read();
    expect(status.overall).toBe("operational");
    expect(status.services.map(({ state }) => state)).toEqual(["ok", "waiting", "waiting", "waiting"]);
  });

  it("is delayed while the attester has no engine, because nothing is confirmed then", async () => {
    for (const service of ["indexer", "publisher"] as const) await beat(service);
    await beat("attester", 0, { state: "awaiting_engine" });
    const status = await read();
    expect(status.overall).toBe("delayed");
    expect(status.services.map(({ state }) => state)).toEqual(["ok", "ok", "ok", "delayed"]);
  });

  it("counts a service that was never seen as down", async () => {
    const status = await read();
    expect(status.overall).toBe("down");
    expect(status.services[2]).toEqual({ name: "publisher", state: "down", lastSeen: 0, version: "" });
  });

  it("notices an indexer that lives but falls behind", async () => {
    for (const service of ["indexer", "publisher", "attester"] as const) await beat(service);
    for (const [lag, state, overall] of [[110, "ok", "operational"], [130, "delayed", "delayed"], [910, "down", "down"]] as const) {
      await setLag(lag);
      const status = await read();
      expect(status.services[1]?.state).toBe(state);
      expect(status.overall).toBe(overall);
      expect(Math.abs(status.indexerLagSeconds - lag)).toBeLessThan(5);
    }
  });
});

describe("the attester's engine", () => {
  it("is the one of the last build until the attester has said which one it runs", async () => {
    expect(await read()).toMatchObject({ engine: bundled, attesterRpcIndependent: false });
    await beat("attester", 0, { engine: verdict, rpcIndependent: true });
    expect(await read()).toMatchObject({ engine: verdict, attesterRpcIndependent: true });
  });

  it("gets no praise for a verdict that cannot be read", async () => {
    await beat("attester", 0, { engine: { engineSha256: "ef".repeat(32) }, rpcIndependent: "yes" });
    expect(await read()).toMatchObject({
      engine: { level: "unknown", engineSha256: "ef".repeat(32), rattleCommit: null, provedAt: null, properties: [] }, attesterRpcIndependent: false,
    });
  });
});

describe("the metrics", () => {
  it("add up the runs that computed old epochs again", async () => {
    expect((await read()).metrics).toMatchObject({ recomputeChecks: 0, recomputeMatches: 0 });
    await world.db.insert(opsRuns).values([
      { command: "recompute-audit", commit: COMMIT, passed: true, summary: { checks: 40, matches: 40 } },
      { command: "recompute-audit", commit: COMMIT, passed: false, summary: { checks: 3, matches: 2 } },
      { command: "recompute-audit", commit: COMMIT, summary: {} }, // still running
      { command: "smoke", commit: COMMIT, passed: true, summary: { checks: 100, matches: 100 } },
    ]);
    expect((await read()).metrics).toMatchObject({ recomputeChecks: 43, recomputeMatches: 42 });
  });

  it("count the epochs that opened in time, and what waits for somebody", async () => {
    const policy = fixed();
    const punctual = await world.open(policy);
    const late = await world.open(policy);
    const hidden = await world.open(policy);
    const own = await world.open(policy);
    await chain.wait(PERIOD);
    const payOut = ({ address, startAt }: typeof late) => world.payOut(address, policy, { id: 1, start: startAt, pool: 1_000n });
    for (const distributor of [punctual, hidden, own]) await payOut(distributor);
    // The period ended two hours ago, and only then the review begins.
    await chain.wait(7_200);
    await payOut(late);
    // Whoever runs other operators is not measured.
    await world.azara.call(ISSUER, own.address, distributorAbi, "scheduleRoles", [chain.address(5), chain.address(6)]);
    await chain.wait(120);
    await world.azara.call(ISSUER, own.address, distributorAbi, "applyRoles");
    await world.index();
    const app = world.another({ hidden: [hidden.address] });
    expect(await read(app)).toMatchObject({ heldEpochs: 0, metrics: { onTimeEpochs: 1, totalEpochs: 2 } });
    // They count again when they turn out to be Azara's own ones, those of its next factory.
    const newest = { address: `0x${"fa".repeat(20)}`, publisher: chain.address(5), attester: chain.address(6) } as const;
    const [today] = await world.db.select().from(factories);
    if (today === undefined) throw new Error("there is no factory");
    await world.db.insert(factories).values({ ...today, ...newest });
    expect((await read(app)).metrics).toMatchObject({ onTimeEpochs: 2, totalEpochs: 3 });
    await world.db.delete(factories).where(eq(factories.address, newest.address));

    const next = ({ address, startAt }: typeof late) => ({ distributor: address, periodStart: startAt + PERIOD });
    await world.db.insert(epochJobs).values([
      { ...next(punctual), state: "held", lastErrorCode: "CAPACITY_EXCEEDED" },
      { ...next(hidden), state: "held", lastErrorCode: "CAPACITY_EXCEEDED" },
      { ...next(own), state: "held", lastErrorCode: "CAPACITY_EXCEEDED" }, // from the time before it changed its operators
      { ...next(late), state: "building" },
      { ...next(late), periodStart: late.startAt, state: "held", lastErrorCode: "ATTESTER_REJECTED" }, // an old one
    ]);
    expect((await read(app)).heldEpochs).toBe(1);
    // Until the next factory is on chain, Azara goes on with the operators of this one.
    const waiting = world.another({ hidden: [hidden.address], config: { ...world.config, factory: newest.address, olderFactories: [world.config.factory] } });
    expect(await read(waiting)).toMatchObject({ contractsReady: false, heldEpochs: 1 });

    // An epoch that its issuer has just stopped, before the publisher has noted that.
    const { distributor, periodStart } = next(late);
    await world.propose(distributor, policy, { id: 2, start: periodStart, pool: 1_000n });
    await world.azara.call(ISSUER, distributor, distributorAbi, "cancel", [2n]);
    await world.index();
    const isNext = and(eq(epochJobs.distributor, distributor), eq(epochJobs.periodStart, periodStart));
    await world.db.update(epochJobs).set({ state: "proposed", epochId: 2 }).where(isNext);
    expect((await read(app)).heldEpochs).toBe(2);
  });
});
