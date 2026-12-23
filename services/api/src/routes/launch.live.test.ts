import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { writeSetting } from "@azara/db";
import type { Settings } from "@azara/db";
import { launchSteps } from "@azara/db/schema";
import { launchResponse, peerLaunchResponse } from "@azara/protocol/api";
import { MAINNET_STEPS, TESTNET_STEPS } from "@azara/protocol/launch";
import { signRequest } from "@azara/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ApiContext, App } from "../context.ts";
import { COMMIT, createWorld, get, read, readError, send, WEB_ORIGIN } from "../testing/world.ts";
import type { World } from "../testing/world.ts";

const SECRET = "a secret of this test only";
const INTERNAL = "/v1/internal/launch";
const OTHER_COMMIT = "f".repeat(40);
const costs = { deployWei: "1000", testsWei: "2000", canaryWei: "500", reserveWei: "1500" };
const funding = { address: `0x${"7e".repeat(20)}` as const, requiredWei: "5000", costs, balanceWei: "12", checkedAt: 1_800_000_000 };
const gate: Settings["gate"] = {
  commit: COMMIT, passed: true, checkedAt: 1_800_000_000, items: [{ id: "soak", label: "72 hours without an error", passed: true, detail: "Nothing went wrong." }],
};
const mainnetFunding = { address: `0x${"4e".repeat(20)}` as const, requiredWei: "9000", costs: { ...costs, reserveWei: "5500" }, balanceWei: "1" };
const peer = (change: Partial<Settings["peer"]> = {}): Settings["peer"] => ({
  env: "production", commit: COMMIT, gate: { passed: false, checkedAt: null, items: [] }, funding: mainnetFunding, siteOpen: false, siteUrl: "https://azara.example",
  steps: [{ id: "M2", label: "Wait for mainnet funds", state: "waiting", startedAt: 5, finishedAt: null, transactions: [], detail: "Still waiting." }],
  receivedAt: 1_800_000_000, ...change,
});

let chain: TestChain;
let world: World;
let staging: App;

beforeAll(async () => {
  chain = await startChain();
  world = await createWorld(chain);
  staging = as("staging");
});
afterAll(async () => {
  await world.database.drop();
  chain.stop();
});

const as = (appEnv: ApiContext["config"]["appEnv"], change: Partial<ApiContext> = {}) =>
  world.another({ config: { ...world.config, appEnv }, peerSecret: SECRET, ...change });

describe("the launch page", () => {
  it("has nothing to say before there is an address to send funds to", async () => {
    expect(await readError(send(staging, "/v1/launch"))).toMatchObject({ status: 503, code: "UPSTREAM_UNAVAILABLE" });
    await writeSetting(world.db, "funding", funding);
    const launch = await get(staging, launchResponse, "/v1/launch");
    expect(launch).toMatchObject({
      commit: COMMIT,
      testnet: { state: "waiting_for_funds", chainId: 46_630, address: funding.address, requiredWei: "5000", costs, balanceWei: "12", soakEndsAt: null },
      gate: { passed: false, checkedAt: null, items: [] },
      mainnet: { state: "locked", address: null, requiredWei: null, costs: null, balanceWei: null, siteUrl: null },
    });
    expect(launch.testnet.steps.map(({ id, label, state }) => [id, label, state])).toEqual(TESTNET_STEPS.map(({ id, label }) => [id, label, "pending"]));
    expect(launch.mainnet.steps.map(({ id, state }) => [id, state])).toEqual(MAINNET_STEPS.map(({ id }) => [id, "pending"]));
  });

  it("shows what every step has done", async () => {
    const transactions = [`0x${"12".repeat(32)}` as const];
    await world.db.insert(launchSteps).values([
      { id: "T1", state: "done", startedAt: new Date(1_800_000_000_700), finishedAt: new Date(1_800_000_060_000), detail: { transactions, message: "The funds are there.", secret: "for ops" } },
      { id: "T7", state: "waiting", startedAt: new Date(1_800_000_100_000), detail: { endsAt: 1_800_300_000 } },
    ]);
    const { testnet } = await get(staging, launchResponse, "/v1/launch");
    expect(testnet).toMatchObject({ state: "soaking", soakEndsAt: 1_800_300_000 });
    expect(testnet.steps[0]).toEqual({
      id: "T1", label: "Wait for testnet funds", state: "done", startedAt: 1_800_000_000, finishedAt: 1_800_000_060, transactions, detail: "The funds are there.",
    });
    expect(testnet.steps[6]).toMatchObject({ id: "T7", state: "waiting", detail: null });
  });

  it("names the mainnet address only for the version that has passed on both sides", async () => {
    const mainnet = async (stored: Settings["gate"], other: Settings["peer"]) => {
      await writeSetting(world.db, "gate", stored);
      await writeSetting(world.db, "peer", other);
      return (await get(staging, launchResponse, "/v1/launch")).mainnet;
    };
    const locked = { state: "locked", address: null, requiredWei: null, costs: null, balanceWei: null };
    expect(await mainnet({ ...gate, passed: false }, peer())).toMatchObject(locked);
    expect(await mainnet({ ...gate, commit: OTHER_COMMIT }, peer())).toMatchObject(locked);
    expect(await mainnet(gate, peer({ commit: OTHER_COMMIT }))).toMatchObject(locked);
    expect(await mainnet(gate, peer({ funding: null }))).toMatchObject({ ...locked, state: "waiting_for_funds" });

    const open = await mainnet(gate, peer());
    expect(open).toMatchObject({ state: "waiting_for_funds", ...mainnetFunding, siteUrl: null });
    expect(open.steps[1]).toEqual(peer().steps[0]);
    expect((await get(staging, launchResponse, "/v1/launch")).gate).toEqual({ passed: gate.passed, checkedAt: gate.checkedAt, items: gate.items });
    expect(await mainnet(gate, peer({ siteOpen: true }))).toMatchObject({ siteUrl: "https://azara.example" });
    // A gate that was checked again later, or a newer version on one side, doesn't take back what exists.
    const steps = (["M1", "M2", "M3"] as const).map((id) => ({ id, label: "", state: "done" as const, startedAt: 1, finishedAt: 2, transactions: [], detail: null }));
    expect(await mainnet({ ...gate, passed: false }, peer({ commit: OTHER_COMMIT, steps }))).toMatchObject({ ...mainnetFunding, state: "running" });
  });

  it("exists in rehearsal and on staging only", async () => {
    await get(as("rehearsal"), launchResponse, "/v1/launch");
    expect(await readError(send(as("production"), "/v1/launch"))).toMatchObject({ status: 404, code: "NOT_FOUND" });
  });
});

describe("what staging and production tell each other", () => {
  const ask = (app: App, signature?: string) => send(app, INTERNAL, signature === undefined ? {} : { headers: { "X-Azara-Signature": signature } });
  const sign = (secret = SECRET, path = INTERNAL, at?: number) => signRequest(secret, { method: "GET", path }, at);

  it("is told to the other one", async () => {
    await writeSetting(world.db, "gate", gate);
    const response = await ask(staging, sign());
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const told = await read(peerLaunchResponse, response);
    expect(told).toMatchObject({ env: "staging", commit: COMMIT, gate: { passed: true }, siteOpen: true, siteUrl: WEB_ORIGIN });
    expect(told.funding).toEqual({ address: funding.address, requiredWei: "5000", costs, balanceWei: "12" });
    expect(told.steps.map(({ id }) => id)).toEqual(TESTNET_STEPS.map(({ id }) => id));

    const production = await read(peerLaunchResponse, ask(as("production"), sign()));
    expect(production).toMatchObject({ env: "production", siteOpen: false });
    expect(production.steps.map(({ id }) => id)).toEqual(MAINNET_STEPS.map(({ id }) => id));
  });

  it("says nothing about the funds while nobody should send any", async () => {
    await writeSetting(world.db, "funding", { ...funding, isHidden: true });
    expect((await read(peerLaunchResponse, ask(staging, sign()))).funding).toBeNull();
    expect(await readError(send(staging, "/v1/launch"))).toMatchObject({ status: 503, code: "UPSTREAM_UNAVAILABLE" });
    await writeSetting(world.db, "funding", funding);
    expect((await read(peerLaunchResponse, ask(staging, sign()))).funding).toMatchObject({ address: funding.address, requiredWei: "5000" });
  });

  it("does not exist for anybody else", async () => {
    const old = Math.floor(Date.now() / 1_000) - 61;
    const nothing = { status: 404, code: "NOT_FOUND", message: "There is nothing at this path." };
    for (const signature of [undefined, "", "x", sign("another secret"), sign(SECRET, "/v1/launch"), sign(SECRET, INTERNAL, old)]) {
      expect(await readError(ask(staging, signature))).toMatchObject(nothing);
    }
    expect(await readError(ask(as("staging", { peerSecret: null }), sign()))).toMatchObject(nothing);
    expect(await readError(ask(as("rehearsal"), sign()))).toMatchObject(nothing);
  });
});
