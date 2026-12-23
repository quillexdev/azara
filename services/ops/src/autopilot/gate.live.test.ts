// The gate against a real database, and its half for production against a private chain that
// answers as mainnet, through two RPCs of which one can lie.
import { createReader } from "@azara/chain/clients";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { readSetting, writeSetting } from "@azara/db";
import type { HeartbeatDetail, Settings } from "@azara/db";
import { attesterHeartbeats, heartbeats, launchSteps, opsRuns, settings } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import type { Address, Hex } from "@azara/protocol";
import { concatHex, padHex, stringToHex, toHex } from "viem";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { buildContracts, expectedCode } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { openTestOps } from "../testing/environment.ts";
import type { TestOps } from "../testing/environment.ts";
import { startRpc } from "../testing/server.ts";
import type { TestServer } from "../testing/server.ts";
import { COMMIT, newAddress } from "../testing/setup.ts";
import { checkGate, GATE_ITEMS } from "./gate.ts";
import { SUITES } from "./suites.ts";
import { keepGateFresh } from "./testnet.ts";
import { TOOLS } from "./tools.ts";

const OTHER_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const now = () => Math.floor(Date.now() / 1_000);
const { signal } = new AbortController();

let database: TestDatabase;
let builds: ContractBuilds;

beforeAll(async () => {
  builds = buildContracts();
  database = await createTestDatabase(inject("postgresPort"));
});
afterAll(async () => {
  await database.drop();
});

/** The items that did not pass, with what the gate says about them. */
const missing = ({ items }: Settings["gate"]) => Object.fromEntries(items.filter(({ passed }) => !passed).map(({ id, detail }) => [id, detail]));

describe("the test network", () => {
  const evidence = "https://github.com/quillexdev/azara/blob/run-1-rc1/reports/run-1/rehearsal.md";
  const run = { finishedAt: "2026-01-02T03:04:05Z", passed: true, evidence };
  const failedRun = { ...run, passed: false };
  const good = {
    tag: "run-1-rc1", commit: COMMIT,
    rehearsal: { runs: [failedRun, run, run, run] },
    contracts: {
      slither: { high: 0, medium: 0 }, coverage: { lines: 100, statements: 100, branches: 98, functions: 100 }, mutations: { planted: 20, caught: 20 }, evidence,
    },
    review: { round: 4, newFindings: 0, evidence },
    restore: { passed: true, evidence },
  };
  const production = {
    env: "production" as const, commit: COMMIT, funding: null, siteOpen: false, steps: [],
    gate: { passed: true, items: (["rpc", "assets", "limits"] as const).map((id) => ({ id, label: "", passed: true, detail: `${id} is fine` })) },
  };
  let ops: TestOps;

  const check = (file: unknown = good) => checkGate(ops, { readEvidence: () => Promise.resolve(file) }, signal);
  type Change = Partial<Omit<Settings["peer"], "gate">> & { gate?: Partial<Settings["peer"]["gate"]> };
  const hear = ({ gate, ...change }: Change = {}) =>
    writeSetting(ops.db, "peer", { ...production, ...change, gate: { ...production.gate, checkedAt: now(), ...gate }, receivedAt: now() });
  const addRun = (command: string, passed: boolean | null, commit = COMMIT) => ops.db.insert(opsRuns).values({ command, commit, passed });
  const finishWatch = (commit = COMMIT) => ops.db.insert(launchSteps)
    .values({ id: "T7", state: "done", detail: { commit, message: "None was stopped." } })
    .onConflictDoUpdate({ target: launchSteps.id, set: { state: "done", detail: { commit } } });

  beforeEach(async () => {
    const client = createReader({ chainId: 46_630, urls: ["http://127.0.0.1:9"] });
    ops = openTestOps({ appEnv: "staging", client, database: database.app, builds });
    for (const table of [settings, opsRuns, launchSteps]) await ops.db.delete(table);
    for (const command of SUITES) await addRun(command, true);
    await finishWatch();
    await hear();
  });

  it("passes with proof for everything, and says so under its version", async () => {
    const gate = await check();
    expect(missing(gate)).toEqual({});
    expect(gate).toMatchObject({ commit: COMMIT, passed: true });
    expect(gate.items.map(({ id, label }) => ({ id, label }))).toEqual(GATE_ITEMS);
    expect(gate.items.find(({ id }) => id === "rpc")?.detail).toBe("rpc is fine");
    expect(await readSetting(ops.db, "gate")).toEqual(gate);
  });

  it.each([
    ["the last rehearsal failed", { rehearsal: { runs: [run, run, run, failedRun] } }, { rehearsal: "The last three runs have not all passed." }],
    ["there were only two rehearsals", { rehearsal: { runs: [run, run] } }, { rehearsal: "The last three runs have not all passed." }],
    [
      "Slither found something, and too little is tested",
      { contracts: { ...good.contracts, slither: { high: 0, medium: 1 }, coverage: { ...good.contracts.coverage, branches: 97.9 }, mutations: { planted: 20, caught: 19 } } },
      { contracts: `Not good enough: Slither has open findings of high or medium severity, tests cover less than 98% of the code, tests caught 19 of 20 planted errors. ${evidence}` },
    ],
    [
      "too few errors were planted", { contracts: { ...good.contracts, mutations: { planted: 14, caught: 14 } } },
      { contracts: `Not good enough: tests caught 14 of 14 planted errors. ${evidence}` },
    ],
    ["the last review found something", { review: { round: 4, newFindings: 1, evidence } }, { review: `Round 4 found 1 new problems. ${evidence}` }],
    ["no backup came back", { restore: { passed: false, evidence } }, { restore: `The last attempt failed. ${evidence}` }],
  ])("does not pass when %s", async (_, change, expected) => {
    const gate = await check({ ...good, ...change });
    expect(gate.passed).toBe(false);
    expect(missing(gate)).toEqual(expected);
  });

  it("believes nothing in a file about another version, or in none at all", async () => {
    const about = "It could not be checked: reports/run-1/gate.json is about fedcba9, not about this version.";
    expect(missing(await check({ ...good, commit: OTHER_COMMIT }))).toEqual({ rehearsal: about, contracts: about, review: about, restore: about });
    let reads = 0;
    const away = await checkGate(ops, { readEvidence: () => Promise.reject(new Error(`the repository answered with 50${++reads}`)) }, signal);
    expect(reads).toBe(3);
    expect(missing(away).restore).toBe("It could not be checked: the repository answered with 503.");
  });

  it("counts only the newest run of a suite, and only with this version", async () => {
    await addRun("acceptance web", false);
    await addRun("acceptance api", null); // still running, so the one before counts
    expect(missing(await check())).toEqual({ suites: "Not passed with this version: acceptance web." });
    await addRun("acceptance web", true, OTHER_COMMIT);
    expect(missing(await check())).toEqual({ suites: "Not passed with this version: acceptance web." });
    await addRun("acceptance web", true);
    expect(missing(await check())).toEqual({});
  });

  it("does not count a watch that is not over, or was about another version", async () => {
    await finishWatch(OTHER_COMMIT);
    expect(missing(await check())).toEqual({ soak: "The watch over the test network is not over yet." });
    await ops.db.update(launchSteps).set({ state: "running", detail: { commit: COMMIT } });
    expect(missing(await check())).toEqual({ soak: "The watch over the test network is not over yet." });
  });

  it("is checked again until production has its contracts", async () => {
    const again = () => keepGateFresh(ops, { ...TOOLS, readEvidence: () => Promise.resolve(good) }, signal);
    const passed = async () => (await readSetting(ops.db, "gate"))?.passed;
    await again();
    expect(await passed()).toBeUndefined(); // T8 comes first
    await ops.db.insert(launchSteps).values({ id: "T8", state: "done", detail: {} });
    await again();
    expect(await passed()).toBe(true);
    // From here on, production no longer checks itself. That says nothing about what has happened.
    const created = { id: "M3" as const, label: "", state: "done" as const, startedAt: 1, finishedAt: 2, transactions: [], detail: null };
    await hear({ gate: { checkedAt: now() - 3_601 }, steps: [created] });
    await again();
    expect(await passed()).toBe(true);
    await hear({ gate: { checkedAt: now() - 3_601 }, steps: [{ ...created, state: "running" }] });
    await again();
    expect(await passed()).toBe(false);
    // The website stays open while another factory is launched, and that one needs the gate as well.
    await hear({ siteOpen: true, steps: [{ ...created, state: "pending" }] });
    await again();
    expect(await passed()).toBe(true);
  });

  it("does not answer for production", async () => {
    const all = (detail: string) => ({ rpc: detail, assets: detail, limits: detail });
    await hear({ commit: OTHER_COMMIT });
    expect(missing(await check())).toEqual(all("Production runs another version."));
    await hear({ env: "staging" });
    expect(missing(await check())).toEqual(all("Production has not answered yet."));
    await hear({ gate: { items: [] } });
    expect(missing(await check())).toEqual(all("Production has not checked this yet."));
    await hear({ gate: { checkedAt: now() - 3_601 } });
    expect(missing(await check())).toEqual(all("Production has not checked itself for a while."));
    await hear({ gate: { items: [...production.gate.items.slice(1), { id: "rpc", label: "", passed: false, detail: "They don't agree." }] } });
    expect(missing(await check())).toEqual({ rpc: "They don't agree." });
    await ops.db.delete(settings);
    expect(missing(await check())).toEqual(all("Production has not answered yet."));
  });
});

describe("production", () => {
  const WETH: Address = "0x0bd7d308f8e1639fab988df18a8011f41eacad73";
  const USDG: Address = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
  const LIMITS = { ETH: String(2n * 10n ** 18n), WETH: String(2n * 10n ** 18n), USDG: "5000000000" };
  let chain: TestChain;
  let rpc: TestServer;
  /** What the second RPC does to an answer. */
  let lie: (method: string, result: unknown) => unknown;
  let ops: TestOps;

  /** Puts a token where mainnet has one. Its fifth slot holds the symbol. */
  const place = async (address: Address, code: Hex, symbol: string) => {
    await chain.client.setCode({ address, bytecode: code });
    const word = concatHex([padHex(stringToHex(symbol), { size: 31, dir: "right" }), toHex(2 * symbol.length, { size: 1 })]);
    await chain.client.setStorageAt({ address, index: 4, value: word });
  };
  const beat = async (service: "publisher" | "attester", detail: HeartbeatDetail, version = COMMIT, at = new Date()) => {
    const [db, table] = service === "publisher" ? [database.app.db, heartbeats] as const : [database.attester.db, attesterHeartbeats] as const;
    await db.insert(table).values({ service, version, detail, at }).onConflictDoUpdate({ target: table.service, set: { version, detail, at } });
  };
  const open = (rpcB = rpc.url) => openTestOps({ appEnv: "production", client: chain.reader, database: database.app, builds, doors: { rpcA: chain.url, rpcB } });
  const check = async (target = ops) => missing(await checkGate(target, { readEvidence: () => Promise.reject(new Error("production has no file")) }, signal));

  beforeAll(async () => {
    chain = await startChain(now() - 400, 4_663);
    rpc = await startRpc(chain.url, (method, result) => lie(method, result));
    const { RehearsalWETH, StagingUSD } = builds.contracts;
    await place(WETH, expectedCode(RehearsalWETH, {}), "WETH");
    await place(USDG, expectedCode(StagingUSD, { minter: newAddress() }), "USDG");
    for (let i = 1n; i <= 3n; i++) await chain.send(0, WETH, "0x", i);
    await chain.client.mine({ blocks: 400, interval: 1 });
  });
  afterAll(() => {
    rpc.stop();
    chain.stop();
  });
  beforeEach(async () => {
    lie = (_, result) => result;
    ops = open();
    await beat("publisher", { state: "working", maxPools: LIMITS });
    await beat("attester", { state: "working", maxPools: LIMITS, rpcIndependent: true });
  });

  it("answers for its connections, its assets and its limits, and for nothing else", async () => {
    expect(await check()).toEqual({});
    const gate = await readSetting(ops.db, "gate");
    expect(gate).toMatchObject({ commit: COMMIT, passed: true });
    expect(gate?.items.map(({ id }) => id)).toEqual(["rpc", "assets", "limits"]);
    const [rpcs, assets] = gate?.items ?? [];
    expect(rpcs?.detail).toMatch(/^127\.0\.0\.1:\d+ and 127\.0\.0\.1:\d+ agree on block \d+ and on 3 WETH events up to it\.$/);
    expect(assets?.detail).toBe(`Chain 4663 pays with ETH. WETH is ${WETH} with 18 decimals. USDG is ${USDG} with 6 decimals.`);
  });

  it("needs a second RPC that belongs to somebody else", async () => {
    const add = { rpc: "Mainnet needs a second RPC from another provider. Put its address into owner.env as RPC_URL_SECONDARY." };
    expect(await check(open(""))).toEqual(add);
    expect(await check(open(`${chain.url}/`))).toEqual(add);
    await beat("attester", { state: "working", maxPools: LIMITS, rpcIndependent: false });
    expect(await check()).toEqual({ rpc: "The attester shares an RPC provider with the publisher. Put one from another provider into owner.env as RPC_URL_SECONDARY." });
  });

  it("notices an RPC that leaves an event out", async () => {
    lie = (method, result) => (method === "eth_getLogs" ? (result as unknown[]).slice(1) : result);
    expect((await check()).rpc).toMatch(/^The RPCs don't agree on the events up to block \d+\.$/);
  });

  it("notices an RPC on another chain, one that stands still, and one that is down", async () => {
    lie = (method, result) => (method === "eth_chainId" ? "0xb626" : result);
    expect((await check()).rpc).toContain("is on chain 46630.");
    lie = (method, result) => (method === "eth_getBlockByNumber" ? { ...(result as object), timestamp: toHex(now() - 1_000) } : result);
    expect((await check()).rpc).toMatch(/is 100\d seconds behind\.$/);
    expect((await check(open("http://127.0.0.1:9"))).rpc).toMatch(/^It could not be checked: /);
  });

  it("notices a token that is another one than the settings say", async () => {
    await place(USDG, await chain.client.getCode({ address: USDG }) ?? "0x", "FAKE");
    expect(await check()).toEqual({ assets: `${USDG} calls itself FAKE with 6 decimals.` });
    await place(USDG, await chain.client.getCode({ address: USDG }) ?? "0x", "USDG");
    // One RPC is enough to raise doubts.
    lie = (method, result) => (method === "eth_getCode" ? "0x" : result);
    expect(await check()).toEqual({ assets: `There is no contract for WETH at ${WETH}.` });
  });

  it("wants to hear every limit from both operators, and none that is too high", async () => {
    await beat("attester", { state: "working", maxPools: { ...LIMITS, USDG: "5000000001" }, rpcIndependent: true });
    expect(await check()).toEqual({ limits: "The attester has no limit for USDG, or one that is too high." });
    await beat("attester", { state: "working", maxPools: { ETH: LIMITS.ETH, WETH: LIMITS.WETH }, rpcIndependent: true });
    expect(await check()).toEqual({ limits: "The attester has no limit for USDG, or one that is too high." });
    await beat("attester", { state: "working", rpcIndependent: true });
    expect(await check()).toEqual({ limits: "The attester has not said which limits it uses." });
  });

  it("does not count what a service said long ago, or in another version", async () => {
    await beat("attester", { state: "working", maxPools: LIMITS, rpcIndependent: true }, OTHER_COMMIT);
    const other = "Not checked yet, because the attester runs another version.";
    expect(await check()).toEqual({ rpc: other, limits: other });
    await beat("attester", { state: "working", maxPools: LIMITS, rpcIndependent: true }, COMMIT, new Date(Date.now() - 300_000));
    const silent = "Not checked yet, because the attester has been silent for 5 minutes.";
    expect(await check()).toEqual({ rpc: silent, limits: silent });
  });
});
