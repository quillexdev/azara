// The commands of `ops` against a complete Azara. This takes longer than the other tests.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openDatabase, writeSetting } from "@azara/db";
import type { Database } from "@azara/db";
import { contractArtifacts, opsRuns, outboxTxs } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { openRehearsalChain } from "../rehearsal-chain.ts";
import type { RehearsalChain } from "../rehearsal-chain.ts";
import { startStack } from "./stack.ts";
import type { Stack } from "./stack.ts";

const LONG = 150_000;
let stack: Stack;
let database: Database;
let chain: RehearsalChain;

beforeAll(async () => {
  stack = await startStack();
  database = openDatabase({ url: stack.env.DATABASE_URL ?? "" });
  chain = openRehearsalChain(stack.env.RPC_URLS_A ?? "", stack.env.CHAIN_ADMIN_SECRET ?? "");
}, LONG);
afterAll(async () => {
  await database.close();
  await stack.stop();
}, LONG);

/** Runs a command and returns what it found out. No command may ever show a secret. */
async function run(...command: string[]) {
  const { code, output } = await stack.ops(...command);
  for (const name of ["DEPLOYER_PRIVATE_KEY", "TEST_MNEMONIC", "APP_DB_PASSWORD", "MIGRATOR_DB_PASSWORD", "CHAIN_ADMIN_SECRET"]) {
    expect(output, name).not.toContain(stack.env[name]);
  }
  const finished = output.split("\n").find((line) => line.includes('"msg":"finished"')) ?? "{}";
  return { code, output, summary: (JSON.parse(finished) as { summary?: Record<string, unknown> }).summary };
}

/** Starts a reset, and sends it these signals while no service has a database. */
async function interruptReset(...signals: NodeJS.Signals[]): Promise<number | null> {
  const child = spawn(process.execPath, ["services/ops/src/main.ts", "rehearsal-reset"], {
    cwd: path.resolve(import.meta.dirname, "../../../.."), env: { ...process.env, ...stack.env }, stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
  const isEmpty = new Promise<void>((resolve) => {
    child.stdout.on("data", (part: Buffer) => {
      if (part.includes("the chain and the database are empty")) resolve();
    });
  });
  await Promise.race([isEmpty, ended]);
  for (const signal of signals) {
    child.kill(signal);
    await sleep(50);
  }
  return await ended;
}

const factory = () => chain.client.getCode({ address: stack.env.FACTORY_ADDRESS as Address });

it("runs with contracts, money and every service", async () => {
  const { code, summary } = await run("status");
  expect(code).toBe(0);
  expect(summary?.contracts).toMatchObject([
    { name: "AzaraFactory", address: stack.env.FACTORY_ADDRESS, isDeployed: true }, { name: "StagingUSD", isDeployed: true },
    { name: "StagingToken", isDeployed: true }, { name: "RehearsalWETH", isDeployed: true },
  ]);
  expect(summary?.wallets).toMatchObject([
    { wallet: "treasury", transactions: 6 }, { wallet: "publisher", address: stack.env.PUBLISHER_ADDRESS }, { wallet: "attester", address: stack.env.ATTESTER_ADDRESS },
  ]);
  expect(JSON.stringify(summary?.wallets)).not.toContain('"balance":"0"');
  const services = summary?.services as { service: string; state: string }[];
  expect(services.map(({ service }) => service).sort()).toEqual(["api", "attester", "indexer", "publisher"]);
  expect(services.map(({ state }) => state)).toEqual(services.map(() => "working"));
  expect((summary?.runs as { command: string; passed: boolean }[]).map(({ command, passed }) => [command, passed])).toEqual([
    ["distribute-gas", true], ["contracts-deploy", true], ["database-setup", true],
  ]);
}, LONG);

it("deploys only once, and says that the contracts are as they were built", async () => {
  const again = await run("contracts-deploy");
  expect(again.code).toBe(1);
  expect(again.summary?.error).toBe("every contract was deployed before, so nothing was sent");
  const verified = await run("contracts-verify");
  expect(verified.code).toBe(0);
  expect(verified.summary?.sources).toBe("this environment has no explorer");
  expect((await database.db.select().from(contractArtifacts)).map(({ commit }) => commit)).toEqual(Array.from({ length: 3 }, () => stack.env.APP_COMMIT));
}, LONG);

it("prepares the database again without losing anything", async () => {
  expect(await run("database-setup")).toMatchObject({ code: 0, summary: { migrations: [] } });
  expect(await database.db.$count(contractArtifacts)).toBe(3);
}, LONG);

it("knows what a launch would cost, and which commands there are", async () => {
  const estimate = await run("estimate-funding");
  expect(estimate.code).toBe(0);
  expect(BigInt(String(estimate.summary?.required))).toBeGreaterThan(10n ** 16n);
  const unknown = await run("make-money");
  expect(unknown.code).toBe(2);
  expect(unknown.output).toContain('there is no command \\"make-money\\"');
  expect(await run("rehearsal-reset", "indexer", "mailer")).toMatchObject({ code: 1, summary: { error: "there is no service mailer" } });
  expect(await factory()).toBeDefined();
}, LONG);

it("gives the database back when a reset is stopped in the middle, even twice", async () => {
  expect(await interruptReset("SIGTERM", "SIGTERM")).toBe(1);
  const [last] = await database.db.select().from(opsRuns).orderBy(desc(opsRuns.id)).limit(1);
  expect(last).toMatchObject({ passed: false, summary: { error: "received SIGTERM" } });
}, LONG);

it("starts from nothing after a reset, even when the one before was killed", async () => {
  expect(await interruptReset("SIGKILL")).toBeNull();
  const reset = await run("rehearsal-reset");
  expect(reset.code, reset.output).toBe(0);
  expect(reset.summary).toMatchObject({ services: ["api", "indexer", "publisher", "attester"] });
  expect(await database.db.select().from(outboxTxs)).toEqual([]);
  expect((await database.db.select().from(opsRuns)).map(({ command }) => command)).toEqual(["rehearsal-reset"]);
  expect(await factory()).toBeUndefined();
  const status = await run("status");
  expect(status.summary?.wallets).toMatchObject(Array.from({ length: 3 }, () => ({ balance: "0", transactions: 0 })));
  expect(status.summary?.contracts).toMatchObject(Array.from({ length: 4 }, () => ({ isDeployed: false })));

  // The Treasury starts at nonce 0 again, so the factory gets the address that every service knows.
  const poor = await run("contracts-deploy");
  expect(poor.code).toBe(1);
  expect(poor.summary?.error).toContain("holds only 0");
  // What /launch asks for has to be enough for the contracts and for the operators.
  const [treasury] = status.summary?.wallets as { address: Address }[];
  expect((await run("rehearsal-fund")).summary).toMatchObject({ address: treasury?.address, before: "0" });
  expect((await run("contracts-deploy")).code).toBe(0);
  expect(await factory()).toBeDefined();
  expect((await run("distribute-gas")).code).toBe(0);
  const rows = await database.db.select().from(outboxTxs).where(eq(outboxTxs.status, "confirmed")).orderBy(outboxTxs.id);
  expect(rows.map(({ nonce }) => nonce)).toEqual([0, 1, 2, 3, 4, 5]);
}, LONG);

it("pays exactly what /launch asks for, however the price of gas has moved since then", async () => {
  const [treasury] = (await run("status")).summary?.wallets as { address: Address; balance: string }[];
  if (treasury === undefined) throw new Error("the Treasury has no address");
  const { address, balance: before } = treasury;
  // No estimate ever ends in such a number.
  const asked = 1_234_567_890_123_456_789n;
  const costs = { deployWei: String(asked), testsWei: "0", canaryWei: "0", reserveWei: "0" };
  await writeSetting(database.db, "funding", { address, requiredWei: String(asked), costs, balanceWei: before, checkedAt: 0 });
  expect((await run("rehearsal-fund")).summary).toEqual({ address, before, after: String(BigInt(before) + asked) });
}, LONG);

it("leaves nothing behind", async () => {
  const other = await startStack({ isEmpty: true });
  const folder = path.dirname(other.envFile);
  expect(existsSync(folder)).toBe(true);
  await other.stop();
  expect(existsSync(folder)).toBe(false);
  await expect(fetch(other.env.RPC_URLS_A ?? "")).rejects.toThrow();
}, LONG);
