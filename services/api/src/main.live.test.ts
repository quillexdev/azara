// The two programs that Railway starts, each in a process of its own.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { get as request } from "node:http";
import type { IncomingMessage } from "node:http";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { freePort } from "@azara/chain/testing/ports";
import { openDatabase, SCHEMA_VERSION, schemaVersion } from "@azara/db";
import { heartbeats, ledgers } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { configResponse, statusResponse } from "@azara/protocol/api";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";

const COMMIT = "0123456789abcdef";

type Program = { child: ChildProcess; output: () => string; ended: Promise<number | null> };

let chain: TestChain;
let database: TestDatabase;
const programs: Program[] = [];

beforeAll(async () => {
  chain = await startChain();
  database = await createTestDatabase(inject("postgresPort"));
});
afterEach(async () => {
  for (const { child, ended } of programs.splice(0)) {
    child.kill("SIGKILL");
    await ended;
  }
});
afterAll(async () => {
  await database.drop();
  chain.stop();
});

function run(file: string, variables: Record<string, string>): Program {
  let text = "";
  const child = spawn(process.execPath, [file], {
    cwd: import.meta.dirname, env: { PATH: process.env.PATH ?? "", APP_COMMIT: COMMIT, ...variables }, stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (part: Buffer) => { text += part.toString(); });
  const program = { child, output: () => text, ended: new Promise<number | null>((done) => child.once("exit", done)) };
  programs.push(program);
  return program;
}

async function start(change: Record<string, string> = {}) {
  const port = await freePort();
  const program = run("main.ts", {
    APP_ENV: "rehearsal", DATABASE_URL: database.urls.app, PORT: String(port), WEB_ORIGIN: "https://azara.example/", RPC_URLS_A: chain.url,
    CHAIN_ID: "46630", FACTORY_ADDRESS: `0x${"fa".repeat(20)}`, SAFE_MODE: "age", SAFE_LAG_SECONDS: "0", ALLOWED_PERIODS: "60,3600",
    SUPPORTED_ASSETS: "ETH", MAX_POOL: "ETH=2", RPC_REQUESTS_PER_SECOND: "100", ...change,
  });
  const ask = (path: string, init: RequestInit = {}, host = "127.0.0.1") => fetch(`http://${host}:${port}${path}`, init);
  return { ...program, ask, port };
}

/** Waits until a path answers with this status. */
const answers = (ask: () => Promise<Response>, status: number) =>
  vi.waitFor(async () => { expect((await ask()).status).toBe(status); }, { timeout: 20_000, interval: 100 });

describe("the API", () => {
  it("answers over IPv4 and IPv6, gives signs of life, and ends when it is told to", async () => {
    const { ask, child, ended, output } = await start();
    await answers(() => ask("/readyz"), 200);
    for (const host of ["127.0.0.1", "[::1]"]) {
      const config = configResponse.parse(await (await ask("/v1/config", {}, host)).json());
      expect(config).toMatchObject({ env: "rehearsal", chainId: 46_630, contractsReady: false, commit: COMMIT, assets: [{ symbol: "ETH" }] });
    }
    const status = statusResponse.parse(await (await ask("/v1/status")).json());
    expect(status.services[0]).toMatchObject({ name: "api", state: "ok" });
    const headers = { Origin: "https://azara.example", "Access-Control-Request-Method": "POST" };
    expect((await ask("/v1/policies", { method: "OPTIONS", headers })).headers.get("Access-Control-Allow-Origin")).toBe("https://azara.example");
    await vi.waitFor(async () => {
      expect(await database.app.db.select().from(heartbeats)).toMatchObject([{ service: "api", version: COMMIT, detail: { state: "working" } }]);
    });

    child.kill("SIGTERM");
    expect(await ended).toBe(0);
    expect(output()).toContain('"msg":"stopped"');
    expect(output()).not.toContain(database.urls.app);
  });

  it("lets a download finish before it ends, but takes no new request", async () => {
    const content = randomBytes(30_000_000);
    const dataHash = `0x${"cd".repeat(32)}` as const;
    await database.app.db.insert(ledgers).values({ dataHash, bodyGzip: content, rawBytes: 1, resultGzip: content, tree: new Uint8Array(32) });
    const { ask, port, child, ended } = await start();
    await answers(() => ask("/readyz"), 200);

    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      request({ host: "127.0.0.1", port, path: `/v1/ledgers/${dataHash}`, headers: { "Accept-Encoding": "gzip" } }, resolve).on("error", reject);
    });
    expect(response.headers).toMatchObject({ "content-encoding": "gzip", "content-length": String(content.length) });
    child.kill("SIGTERM");
    await vi.waitFor(async () => { await expect(ask("/healthz")).rejects.toThrow("fetch failed"); });
    const parts: Buffer[] = [];
    for await (const part of response) parts.push(part as Buffer);
    expect(Buffer.concat(parts).equals(content)).toBe(true);
    expect(await ended).toBe(0);
  });

  it("is alive but not ready while the chain gives no answer", async () => {
    const { ask, child, ended } = await start({ RPC_URLS_A: `http://127.0.0.1:${await freePort()}` });
    await answers(() => ask("/healthz"), 200);
    for (const path of ["/readyz", "/v1/config"]) expect((await ask(path)).status).toBe(503);
    child.kill("SIGTERM");
    expect(await ended).toBe(0);
  });

  it("does not start with the RPC of another chain, or with settings that make no sense", async () => {
    const wrongChain = await start({ APP_ENV: "production", CHAIN_ID: "4663" });
    expect(await wrongChain.ended).toBe(1);
    expect(wrongChain.output()).toContain("is on chain 46630, not 4663");
    const wrongOrigin = await start({ WEB_ORIGIN: "azara" });
    expect(await wrongOrigin.ended).toBe(1);
    expect(wrongOrigin.output()).toContain("WEB_ORIGIN is not valid");
    const wrongAddress = await start({ HIDDEN_DISTRIBUTORS: `0x${"1".repeat(40)}, 0x12` });
    expect(await wrongAddress.ended).toBe(1);
    expect(wrongAddress.output()).toContain("HIDDEN_DISTRIBUTORS is not valid");
  });
});

describe("the migrations", () => {
  const migrate = (url: string) => run("migrate.ts", { APP_ENV: "staging", MIGRATOR_DATABASE_URL: url });

  it("bring an empty database up to date, and leave one alone that is", async () => {
    const name = `empty_${process.pid}`;
    const inEmpty = (url: string) => url.replace(/[^/]+$/, name);
    const admin = openDatabase({ url: database.urls.admin });
    await admin.db.execute(sql.raw(`create database ${name}`));
    const empty = openDatabase({ url: inEmpty(database.urls.admin) });
    try {
      // The same as `prepareRoles`, which would disturb the tests of the roles.
      await empty.db.execute(sql.raw(`grant create on database ${name} to azara_migrator`));
      await empty.db.execute(sql`alter schema public owner to azara_migrator`);
      expect(await schemaVersion(empty.db)).toBe(0);

      const first = migrate(inEmpty(database.urls.migrator));
      expect(await first.ended).toBe(0);
      expect(first.output()).toContain("the database is up to date now");
      expect(await schemaVersion(empty.db)).toBe(SCHEMA_VERSION);
      const second = migrate(inEmpty(database.urls.migrator));
      expect(await second.ended).toBe(0);
      expect(second.output()).toContain("the database was up to date");
    } finally {
      await empty.close();
      await admin.db.execute(sql.raw(`drop database ${name} with (force)`));
      await admin.close();
    }
  });

  it("stop the deployment when they fail, and keep the password to themselves", async () => {
    const { ended, output } = migrate("postgres://nobody:very-secret@127.0.0.1:1/azara");
    expect(await ended).toBe(1);
    expect(output()).toContain("could not be brought up to date");
    expect(output()).not.toContain("very-secret");
  });
});
