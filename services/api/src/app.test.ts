import { openDatabase } from "@azara/db";
import { MAX_SHARES, MAX_UINT256, ZERO_ADDRESS } from "@azara/protocol";
import type { Logger } from "@azara/shared";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import type { ApiContext } from "./context.ts";
import { COMMIT, fixed, post, readError, rpc, send, shares, WEB_ORIGIN } from "./testing/world.ts";

/** Nothing listens there, so every route that needs the database fails. */
const { db } = openDatabase({ url: "postgres://nobody:secret@127.0.0.1:1/azara" });

function start(change: Partial<ApiContext> = {}) {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const client = rpc();
  const app = createApp({
    config: {
      appEnv: "production", chainId: 46_630, factory: `0x${"f".repeat(40)}`, olderFactories: [], allowedPeriods: [3_600n], safeMode: { kind: "tag" },
      explorerUrl: null, explorerApiUrl: null, requestsPerSecond: 5, maxTransfers: 500_000, maxRecipients: 100_000,
      assets: [{ address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18, maxPool: 10n ** 18n }],
    },
    db, client, strangers: client, explorer: null, log: log as unknown as Logger, commit: COMMIT, webOrigin: WEB_ORIGIN, hidden: [], peerSecret: null, siteKey: null,
    ...change,
  });
  return { app, log };
}

const from = (ip: string) => ({ headers: { "X-Real-IP": ip } });

describe("every answer", () => {
  it("has a request ID of its own, whatever the client sends", async () => {
    const { app } = start();
    const init = { headers: { "X-Request-Id": "mine" } };
    const [first, second] = await Promise.all([readError(send(app, "/v1/nothing", init)), readError(send(app, "/v1/nothing", init))]);
    expect(first).toMatchObject({ status: 404, code: "NOT_FOUND", message: "There is nothing at this path." });
    expect(first.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.requestId).not.toBe(second.requestId);
  });

  it("tells browsers to run nothing and to come back only over HTTPS", async () => {
    const { app } = start();
    for (const path of ["/v1/openapi.json", "/v1/nothing", "/v1/stats"]) {
      const { headers } = await send(app, path);
      expect(headers.get("Strict-Transport-Security")).toBe("max-age=31536000");
      expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(headers.get("Content-Security-Policy")).toBe("default-src 'none'");
    }
  });

  it("leaves one line in the log, without the address of the visitor or the query", async () => {
    const { app, log } = start();
    const response = await app.request("/v1/nothing?q=private", from("203.0.113.7"));
    expect(log.info.mock.calls).toEqual([
      [{ requestId: response.headers.get("X-Request-Id"), method: "GET", path: "/v1/nothing", status: 404, ms: expect.any(Number) as number }, "request"],
    ]);
  });

  it("comes without a body for HEAD", async () => {
    const response = await send(start().app, "/v1/openapi.json", { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/json");
    expect(await response.text()).toBe("");
  });
});

describe("a request that fails", () => {
  it("says that the database is away, but not where it is", async () => {
    const { app, log } = start();
    const error = await readError(send(app, "/v1/stats"));
    expect(error).toMatchObject({ status: 503, code: "UPSTREAM_UNAVAILABLE" });
    expect(JSON.stringify(error)).not.toMatch(/ECONNREFUSED|127\.0\.0\.1|select/);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.error).not.toHaveBeenCalled();
  });

  it("says that something is wrong here, but not what", async () => {
    const broken = new Proxy(db, { get: () => () => { throw new Error("secret"); } });
    const { app, log } = start({ db: broken });
    const error = await readError(send(app, "/v1/stats"));
    expect(error).toMatchObject({ status: 500, code: "INTERNAL", message: "Something went wrong on Azara's side." });
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ requestId: error.requestId }), "a request failed");
  });

  it("names the parameter that is not valid", async () => {
    const { app } = start();
    const { status, code, message } = await readError(send(app, "/v1/distributors?limit=101&sort=best"));
    expect({ status, code }).toEqual({ status: 400, code: "BAD_REQUEST" });
    expect(message).toMatch(/limit: .*; sort: /);
    for (const path of ["/v1/distributors/0x1", `/v1/distributors/${ZERO_ADDRESS}/epochs/0`, `/v1/ledgers/${ZERO_ADDRESS}`, `/v1/accounts/${ZERO_ADDRESS}/payouts?status=lost`]) {
      expect(await readError(send(app, path)), path).toMatchObject({ status: 400, code: "BAD_REQUEST" });
    }
  });
});

describe("a body", () => {
  it("has to be JSON, and says so", async () => {
    const { app } = start();
    const json = { "Content-Type": "application/json" };
    expect(await readError(send(app, "/v1/policies", { method: "POST", headers: json, body: "{" }))).toMatchObject({
      status: 400, code: "BAD_REQUEST", message: "The body isn't valid JSON.",
    });
    for (const init of [{ body: "{}" }, { body: "{}", headers: { "Content-Type": "text/plain" } }]) {
      expect(await readError(send(app, "/v1/policies", { method: "POST", ...init }))).toMatchObject({ status: 415, code: "BAD_REQUEST" });
    }
  });

  it("may have 96 KB and not one byte more", async () => {
    const { app } = start();
    const padded = (size: number) => JSON.stringify({ padding: "" }).replace('""', `"${"x".repeat(size - 14)}"`);
    expect(padded(98_304)).toHaveLength(98_304);
    const answer = (body: string | ReadableStream, more: object = {}) =>
      readError(send(app, "/v1/policies", { method: "POST", headers: { "Content-Type": "application/json" }, body, ...more }));
    expect(await answer(padded(98_304))).toMatchObject({ status: 422, code: "POLICY_INVALID" });
    const tooLarge = { status: 413, code: "BAD_REQUEST", message: "The body is larger than 96 KB." };
    expect(await answer(padded(98_305))).toMatchObject(tooLarge);
    // A client that doesn't say how much it sends can't get around that.
    const stream = new Blob([padded(98_305)]).stream();
    expect(await answer(stream, { duplex: "half" })).toMatchObject(tooLarge);
  });

  it("has room for the longest list that the rules allow, also with a line for every value", async () => {
    const { app } = start();
    // Longer numbers would add up to more than 256 bits can hold.
    const share = String(MAX_UINT256 / BigInt(MAX_SHARES));
    const list = shares(Array<number>(MAX_SHARES).fill(1)).map(({ account }) => ({ account, share }));
    const body = JSON.stringify(fixed({ shares: list }), null, 2);
    expect(body.length).toBeGreaterThan(65_536);
    const answer = send(app, "/v1/policies", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    // It has passed every check, and only the database is away.
    expect(await readError(answer)).toMatchObject({ status: 503, code: "UPSTREAM_UNAVAILABLE" });
  });

  it("is a policy that follows every rule", async () => {
    const { app } = start();
    const { status, code, message } = await readError(post(app, "/v1/policies", { ...fixed(), shares: [], extra: 1 }));
    expect({ status, code }).toEqual({ status: 422, code: "POLICY_INVALID" });
    expect(message).toMatch(/shares: .*extra/);
  });
});

describe("a website", () => {
  const ask = (app: ReturnType<typeof start>["app"], method: string, origin: string) =>
    send(app, "/v1/policies", { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": method, "Access-Control-Request-Headers": "content-type" } });

  it("may read from anywhere", async () => {
    const { app } = start();
    for (const path of ["/v1/openapi.json", "/v1/nothing", "/v1/stats"]) {
      const { headers } = await send(app, path, { headers: { Origin: "https://other.example" } });
      expect(headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(headers.get("Access-Control-Expose-Headers")).toBe("Retry-After,X-Request-Id");
    }
    const { status, headers } = await ask(app, "GET", "https://other.example");
    expect(status).toBe(204);
    expect(headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(headers.get("Access-Control-Allow-Methods")).toBe("GET,HEAD");
  });

  it("may write only when it is Azara's own", async () => {
    const { app } = start();
    const own = await ask(app, "POST", WEB_ORIGIN);
    expect(own.headers.get("Access-Control-Allow-Origin")).toBe(WEB_ORIGIN);
    expect(own.headers.get("Access-Control-Allow-Methods")).toBe("POST");
    expect(own.headers.get("Access-Control-Allow-Headers")).toBe("Content-Type");
    expect((await ask(app, "POST", "https://other.example")).headers.get("Access-Control-Allow-Origin")).toBeNull();
    for (const [origin, allowed] of [[WEB_ORIGIN, WEB_ORIGIN], ["https://other.example", null]] as const) {
      const { headers } = await send(app, "/v1/policies", { method: "POST", headers: { Origin: origin } });
      expect(headers.get("Access-Control-Allow-Origin")).toBe(allowed);
    }
  });
});

describe("the rate limit", () => {
  const many = async (count: number, request: (i: number) => Promise<Response> | Response) => {
    const statuses: number[] = [];
    for (let i = 0; i < count; i++) statuses.push((await request(i)).status);
    return statuses;
  };

  it("lets one address read 120 times and write 10 times a minute", async () => {
    const { app } = start();
    const me = from("203.0.113.7");
    const reads = await many(121, (i) => app.request("/v1/nothing", { ...me, method: i % 2 === 0 ? "GET" : "HEAD" }));
    expect(reads).toEqual([...Array<number>(120).fill(404), 429]);
    const writes = await many(11, () => app.request("/v1/nothing", { ...me, method: "POST" }));
    expect(writes).toEqual([...Array<number>(10).fill(404), 429]);

    const refused = await app.request("/v1/nothing", me);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(50);
    expect(Number(refused.headers.get("Retry-After"))).toBeLessThanOrEqual(60);
    expect(await readError(refused)).toMatchObject({ status: 429, code: "RATE_LIMITED" });
    expect((await app.request("/v1/nothing", from("203.0.113.8"))).status).toBe(404);
  });

  it("lets the server of the website read more often, and nobody who guesses its key", async () => {
    const key = "k".repeat(64);
    const { app } = start({ siteKey: key });
    const site = (value: string, method = "GET") => ({ method, headers: { "X-Real-IP": "203.0.113.7", "X-Azara-Site": value } });
    expect(new Set(await many(3_000, () => app.request("/v1/nothing", site(key))))).toEqual(new Set([404]));
    expect((await app.request("/v1/nothing", site(key))).status).toBe(429);
    // What it has used up is not taken from a visitor who shares its address.
    expect(await many(121, (i) => app.request("/v1/nothing", site(["", "k", `${key}k`, "x".repeat(64)][i % 4] ?? "")))).toEqual([...Array<number>(120).fill(404), 429]);
    expect(await many(11, () => app.request("/v1/nothing", site(key, "POST")))).toEqual([...Array<number>(10).fill(404), 429]);
    const { app: withoutKey } = start();
    expect((await many(121, () => withoutKey.request("/v1/nothing", site("")))).at(-1)).toBe(429);
  });

  it("does not believe an address that the client made up", async () => {
    const { app } = start();
    const socket = (remoteAddress: string) => ({ incoming: { socket: { remoteAddress } } });
    const statuses = await many(121, (i) => app.request("/v1/nothing", {
      headers: { "X-Forwarded-For": `10.0.0.${i}`, Forwarded: `for=10.0.0.${i}`, "X-Real-IP": `not an address ${i}` },
    }, socket("::ffff:203.0.113.7")));
    expect(statuses).toEqual([...Array<number>(120).fill(404), 429]);
    expect((await app.request("/v1/nothing", {}, socket("203.0.113.7"))).status).toBe(429);
    expect((await app.request("/v1/nothing", {}, socket("203.0.113.8"))).status).toBe(404);
  });

  it("leaves out what a browser and Railway ask by themselves", async () => {
    const { app, log } = start();
    const me = from("203.0.113.7");
    expect(new Set(await many(130, () => app.request("/v1/policies", { ...me, method: "OPTIONS" })))).toEqual(new Set([204]));
    log.info.mockClear();
    expect(new Set(await many(130, () => app.request("/healthz", me)))).toEqual(new Set([200]));
    expect((await app.request("/readyz", me)).status).toBe(200);
    expect(log.info).not.toHaveBeenCalled();
    expect((await app.request("/v1/nothing", me)).status).toBe(404);
  });
});
