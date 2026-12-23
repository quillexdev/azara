import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { freePort } from "@azara/chain/testing/ports";
import { DrizzleQueryError } from "drizzle-orm";
import { BaseError, InvalidParamsRpcError, RpcRequestError } from "viem";
import type { PublicClient } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Alerts } from "./alerts.ts";
import { connect, waitForFactory } from "./contracts.ts";
import { readEnv } from "./env.ts";
import { startHealthServer } from "./health.ts";
import { censor, createLogger, reasonOf } from "./log.ts";
import { isSignedRequest, signRequest } from "./peer.ts";
import { pauseAfter, repeat } from "./repeat.ts";
import { noteTransactions } from "./transactions.ts";

const log = createLogger("test", "test", "0000000");
log.level = "silent";
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("readEnv", () => {
  const shape = { PRIVATE_KEY: z.string().regex(/^0x[0-9a-f]{64}$/), PORT: z.coerce.number().default(80) };

  it("returns checked values", () => {
    const PRIVATE_KEY = `0x${"ab".repeat(32)}`;
    expect(readEnv(shape, { PRIVATE_KEY })).toEqual({ PRIVATE_KEY, PORT: 80 });
  });

  it("names a wrong variable but never shows its value", () => {
    const read = () => readEnv(shape, { PRIVATE_KEY: "0xsecret" });
    expect(read).toThrow("PRIVATE_KEY is not valid");
    expect(read).not.toThrow("secret");
    expect(() => readEnv(shape, {})).toThrow("PRIVATE_KEY is missing");
  });
});

describe("censor", () => {
  it.each([
    ["request to https://rpc.example/v2/my-api-key failed", "request to https://rpc.example/… failed"],
    ["https://rpc.example?key=abc", "https://rpc.example/…"],
    ["postgres://azara_app:pass@db.internal:5432/azara", "postgres://…@db.internal:5432/azara"],
    ["https://user:pass@rpc.example/path", "https://…@rpc.example/…"],
    ["nothing to hide", "nothing to hide"],
  ])("%s", (text, expected) => {
    expect(censor(text)).toBe(expected);
  });

  const broken = new Error("HTTP request failed. URL: https://rpc.example/v2/my-api-key");

  it("keeps an API key out of every line of the log", () => {
    const written = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const loud = createLogger("test", "test", "0000000");
    loud.info({ err: broken, reason: broken.message, about: [{ url: "https://rpc.example/v2/my-api-key" }], at: new Date(0), wei: 5n }, "it failed");
    const lines = written.mock.calls.map(([line]) => String(line)).join("");
    written.mockRestore();
    expect(lines).toContain("it failed");
    expect(lines).toContain("https://rpc.example/…");
    expect(lines).toContain("1970-01-01");
    expect(lines).not.toContain("my-api-key");
  });

  it("keeps it out of a reason, whatever was thrown", () => {
    expect(reasonOf(broken)).toBe("HTTP request failed. URL: https://rpc.example/…");
    expect(reasonOf("no answer from https://rpc.example/v2/my-api-key")).toBe("no answer from https://rpc.example/…");
  });

  it("gives the words of the other side, and not the long request that it has refused", () => {
    const body = { method: "eth_call", params: [{ data: `0x${"00".repeat(100_000)}` }] };
    const answer = { code: -32_602, message: "historical state 88bbaec0 is not available" };
    const refused = new InvalidParamsRpcError(new RpcRequestError({ body, error: answer, url: "https://rpc.example/v2/my-api-key" }));
    expect(refused.message.length).toBeGreaterThan(100_000);
    expect(reasonOf(refused)).toBe(
      "Invalid parameters were provided to the RPC method. Double check you have provided the correct parameters. historical state 88bbaec0 is not available",
    );
    expect(reasonOf(new BaseError("It is not there."))).toBe("It is not there.");
    const lost = new DrizzleQueryError("insert into payouts", Array.from({ length: 10_000 }, () => "0x00"), new Error("Connection terminated unexpectedly"));
    expect(reasonOf(lost)).toBe("the database: Connection terminated unexpectedly");
  });
});

describe("health server", () => {
  it("is ready once everything it needs works", async () => {
    const port = await freePort();
    const health = await startHealthServer(port, ["database", "rpc"]);
    const status = async (path: string) => (await fetch(`http://127.0.0.1:${port}${path}`)).status;
    expect(await status("/healthz")).toBe(200);
    health.set("database", true);
    expect(await status("/readyz")).toBe(503);
    health.set("rpc", true);
    expect(await status("/readyz")).toBe(200);
    expect(await status("/other")).toBe(404);
    await health.close();
  });
});

describe("signed requests between staging and production", () => {
  const request = { method: "GET", path: "/v1/internal/launch" };
  const signature = signRequest("secret", request, 1_000);

  it.each<[string, string, typeof request, string | undefined, number, boolean]>([
    ["the right secret", "secret", request, signature, 1_059, true],
    ["another secret", "other", request, signature, 1_000, false],
    ["another path", "secret", { ...request, path: "/v1/internal/other" }, signature, 1_000, false],
    ["another method", "secret", { ...request, method: "POST" }, signature, 1_000, false],
    ["an old signature", "secret", request, signature, 1_061, false],
    ["a signature from the future", "secret", request, signature, 939, false],
    ["another time with the same code", "secret", request, signature.replace("1000.", "1001."), 1_000, false],
    ["no signature", "secret", request, undefined, 1_000, false],
    ["nonsense", "secret", request, "1000.zz", 1_000, false],
  ])("%s", (_, secret, asked, given, now, expected) => {
    expect(isSignedRequest(secret, asked, given, now)).toBe(expected);
  });
});

describe("repeat", () => {
  it("goes on after a failure and stops when told to", async () => {
    const stop = new AbortController();
    let rounds = 0;
    await repeat({ name: "test", everyMs: 1, limitMs: 1_000, signal: stop.signal, log }, () => {
      rounds += 1;
      if (rounds === 1) return Promise.reject(new Error("once"));
      if (rounds === 3) stop.abort();
      return Promise.resolve();
    });
    expect(rounds).toBe(3);
  });

  it("raises an alarm when a task goes on failing", async () => {
    const stop = new AbortController();
    const alert = vi.fn<(code: string, message: string) => void>();
    let rounds = 0;
    await repeat({ name: "test", everyMs: 1, limitMs: 1_000, signal: stop.signal, log, alert, alarmAfterMs: 500 }, () => {
      rounds += 1;
      if (rounds === 1) expect(alert).not.toHaveBeenCalled();
      if (rounds === 3) stop.abort();
      return Promise.reject(new Error("no answer"));
    });
    expect(alert.mock.calls.map(([code, message]) => [code, message])).toEqual([["TASK_FAILING", 'the task "test" has not worked for minutes']]);
  });

  it("raises no alarm about a single failure, however long ago the last success was", async () => {
    const stop = new AbortController();
    const alert = vi.fn();
    let rounds = 0;
    await repeat({ name: "prune", everyMs: 300, limitMs: 1_000, signal: stop.signal, log, alert, alarmAfterMs: 100 }, () => {
      rounds += 1;
      if (rounds === 3) stop.abort();
      return rounds === 2 ? Promise.reject(new Error("no answer")) : Promise.resolve();
    });
    expect(alert).not.toHaveBeenCalled();
  });

  it("tries again after a minute at most, also when the turn of a task comes once an hour", () => {
    expect([0, 1, 9].map((failures) => pauseAfter(failures, 3_600_000))).toEqual([3_600_000, 60_000, 60_000]);
    expect([0, 1, 2, 9].map((failures) => pauseAfter(failures, 5_000))).toEqual([5_000, 10_000, 20_000, 60_000]);
  });

  it("tells a slow round to stop", async () => {
    const stop = new AbortController();
    let reason: unknown;
    await repeat({ name: "slow", everyMs: 1, limitMs: 20, signal: stop.signal, log }, (signal) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          reason = signal.reason;
          stop.abort();
          resolve();
        });
      }));
    expect(reason).toMatchObject({ name: "TimeoutError" });
  });
});

describe("connect", () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.close();
      server.closeAllConnections();
    }
  });
  /** An RPC on a chain, whose newest block has the same number. It never answers while that is null. */
  async function startRpc(chainId: number | null) {
    const rpc = { url: "", chainId };
    const server = createServer((_, response) => {
      if (rpc.chainId === null) return;
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: `0x${rpc.chainId.toString(16)}` }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    rpc.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return rpc;
  }
  const open = (rpcs: { url: string }[]) =>
    connect({ chainId: 46_630, urls: rpcs.map(({ url }) => url), requestsPerSecond: 1_000 }, { log, signal: new AbortController().signal });

  it("goes on without an RPC that hangs, and never uses it when it turns out to be on another chain", async () => {
    const [hanging, healthy] = [await startRpc(null), await startRpc(46_630)];
    const client = await open([hanging, healthy]);
    hanging.chainId = 1;
    expect(await client.getBlockNumber()).toBe(46_630n);
  }, 15_000);

  it("refuses an RPC of another chain", async () => {
    await expect(open([await startRpc(46_630), await startRpc(1)])).rejects.toThrow("is on chain 1, not 46630");
  });
});

describe("waitForFactory", () => {
  const [factory, older] = [`0x${"fa".repeat(20)}`, `0x${"fb".repeat(20)}`] as const;
  /** A chain on which the newest factory appears at a certain look. */
  function start(appearsAt: number) {
    const stop = new AbortController();
    const states: unknown[] = [];
    let looks = 0;
    const client = { getCode: () => Promise.resolve(++looks >= appearsAt ? "0x60" : undefined) } as unknown as PublicClient;
    const service = { log, signal: stop.signal, report: ({ state }: { state?: unknown }) => void states.push(state) };
    const missing = vi.fn(() => Promise.resolve());
    return { client, missing, service, states, stop, looks: () => looks };
  }

  it("answers as soon as the factory has code", async () => {
    const { client, missing, service, states } = start(1);
    expect(await waitForFactory(service, client, { factory, olderFactories: [] }, missing)).toBe(true);
    expect(states).toEqual(["working"]);
    expect(missing).not.toHaveBeenCalled();
  });

  it("waits for the first factory, until it is told to stop", async () => {
    const { client, missing, service, states, stop, looks } = start(2);
    const waiting = waitForFactory(service, client, { factory, olderFactories: [] }, missing);
    await vi.waitFor(() => { expect(missing).toHaveBeenCalledOnce(); });
    stop.abort();
    await expect(waiting).rejects.toThrow();
    expect([states, looks()]).toEqual([["awaiting_contracts"], 1]);
  });

  it("doesn't keep the distributors of an older factory waiting for the next one", async () => {
    const { client, missing, service, states } = start(2);
    expect(await waitForFactory(service, client, { factory, olderFactories: [older] }, missing)).toBe(false);
    expect(states).toEqual(["working"]);
    expect(missing).toHaveBeenCalledOnce(); // whatever has to be remembered from before it exists
  });
});

describe("noteTransactions", () => {
  it("names the transaction in every line about it", () => {
    const [info, alert] = [vi.fn(), vi.fn()];
    const note = noteTransactions({ log: { info } as never, alert });
    const [purpose, hash] = ["attest:0x1:7", `0x${"ab".repeat(32)}`] as const;
    note({ type: "sent", purpose, hash });
    note({ type: "failed", purpose, error: "TooEarly" });
    note({ type: "late", purpose, hash, refusal: null });
    note({ type: "late", purpose, hash, refusal: "insufficient funds for gas" });
    note({ type: "held", purpose, error: "it could cost 0.2 ETH" });
    expect(info.mock.calls).toEqual([
      [{ purpose, txHash: hash }, "transaction sent"], [{ purpose, error: "TooEarly" }, "transaction failed"],
      [{ purpose, txHash: hash, refusal: null }, "transaction late"], [{ purpose, txHash: hash, refusal: "insufficient funds for gas" }, "transaction late"],
      [{ purpose, error: "it could cost 0.2 ETH" }, "transaction held"],
    ]);
    expect(alert.mock.calls).toEqual([
      ["TASK_FAILING", "a transaction has been waiting to be mined for minutes", { purpose, txHash: hash }, "a late transaction"],
      ["TASK_FAILING", "a transaction has been waiting to be mined for minutes. The RPC says: insufficient funds for gas", { purpose, txHash: hash }, "a late transaction"],
      ["FEE_TOO_HIGH", "transactions wait, because one could cost more than MAX_TX_FEE_WEI", { purpose, reason: "it could cost 0.2 ETH" }],
    ]);
  });
});

describe("Alerts", () => {
  it("sends an alarm once and keeps it for the heartbeat", () => {
    const send = vi.fn(() => Promise.resolve(new Response()));
    vi.stubGlobal("fetch", send);
    const alerts = new Alerts({ log, webhook: "https://hooks.example/abc", origin: "test publisher" });
    alerts.raise("EPOCH_HELD", "epoch 3 is on hold");
    alerts.raise("EPOCH_HELD", "epoch 3 is on hold");
    alerts.raise("LOW_GAS", "the publisher needs gas");
    expect(send).toHaveBeenCalledTimes(2);
    expect(alerts.recent.map(({ code }) => code)).toEqual(["LOW_GAS", "EPOCH_HELD"]);
  });

  const HOUR = 3_600_000;
  /** Alarms for a webhook that refuses everything until `heal` is called. */
  function refusing() {
    vi.useFakeTimers({ now: new Date("2026-12-23T06:00:00.000Z") });
    const send = vi.fn((_url: string, _init: { body: string }) => Promise.resolve(new Response(null, { status: 429 })));
    vi.stubGlobal("fetch", send);
    const alerts = new Alerts({ log, webhook: "https://hooks.example/abc", origin: "test publisher" });
    return { alerts, send, heal: () => void send.mockImplementation(() => Promise.resolve(new Response())) };
  }

  it("tries again until the webhook takes an alarm, because many are raised only once", async () => {
    const { alerts, send, heal } = refusing();
    alerts.raise("UNEXPECTED_PROPOSAL", "epoch 7 was proposed with our key");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(send).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(9 * HOUR);
    expect(send).toHaveBeenCalledTimes(14);
    alerts.raise("UNEXPECTED_PROPOSAL", "epoch 7 was proposed with our key"); // the first one is still on its way
    expect(send).toHaveBeenCalledTimes(14);

    heal();
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(send).toHaveBeenCalledTimes(15);
    const { content } = JSON.parse(send.mock.calls.at(-1)?.[1].body ?? "") as { content: string };
    expect(content).toBe("[test publisher] critical: UNEXPECTED_PROPOSAL (since 2026-12-23T06:00:00.000Z). epoch 7 was proposed with our key");
  });

  it("knows an alarm again whose text names another amount each time, also after a restart", async () => {
    const { alerts, send, heal } = refusing();
    heal();
    const lack = (amount: string) => {
      alerts.raise("LOW_GAS", `publisher will run out of gas. Send ${amount} ETH`, {}, "publisher");
    };
    for (const amount of ["0.1", "0.2", "0.3"]) lack(amount);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6 * HOUR);
    lack("0.4");
    expect(send).toHaveBeenCalledTimes(2);
    expect(alerts.recent.map(({ message }) => message)).toEqual(["publisher will run out of gas. Send 0.4 ETH"]);

    const next = new Alerts({ log, webhook: null, origin: "test publisher" });
    next.restore(alerts.recent);
    next.raise("LOW_GAS", "publisher will run out of gas. Send 0.5 ETH", {}, "publisher");
    expect(next.recent.map(({ message }) => message)).toEqual(["publisher will run out of gas. Send 0.5 ETH"]);
  });

  it("gives up an alarm that newer ones have replaced, and raises it anew after that", async () => {
    const { alerts, send, heal } = refusing();
    alerts.raise("EPOCH_HELD", "epoch 3 is on hold");
    for (let i = 0; i < 20; i++) alerts.raise("EPOCH_HELD", `the next epoch of distributor ${i} waits`);
    await vi.advanceTimersByTimeAsync(0);
    heal();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(send).toHaveBeenCalledTimes(21 + 20);
    alerts.raise("EPOCH_HELD", "epoch 3 is on hold");
    expect(send).toHaveBeenCalledTimes(42);
  });

  it("keeps what an earlier process has raised", () => {
    const alerts = new Alerts({ log, webhook: null, origin: "test publisher" });
    const former = { code: "UNEXPECTED_PROPOSAL", message: "epoch 7 was proposed with our key", at: "2026-12-23T00:00:00.000Z" };
    alerts.restore([former, { ...former, code: "OF_ANOTHER_VERSION" }]);
    alerts.raise("LOW_GAS", "the publisher needs gas");
    expect(alerts.recent.map(({ code }) => code)).toEqual(["LOW_GAS", "UNEXPECTED_PROPOSAL"]);
    // The problem may still be there, and the restart may have come before the message was out.
    alerts.raise("UNEXPECTED_PROPOSAL", former.message);
    expect(alerts.recent.map(({ code }) => code)).toEqual(["UNEXPECTED_PROPOSAL", "LOW_GAS"]);
    expect(alerts.recent[0]?.at).not.toBe(former.at);
  });

  it("tells nobody the address of an RPC, which can hold a key", () => {
    const send = vi.fn((_url: string, _init: { body: string }) => Promise.resolve(new Response()));
    vi.stubGlobal("fetch", send);
    const alerts = new Alerts({ log, webhook: "https://hooks.example/abc", origin: "test publisher" });
    alerts.raise("EPOCH_HELD", "no answer from https://rpc.example/v2/my-api-key");
    expect(alerts.recent.at(0)?.message).toBe("no answer from https://rpc.example/…");
    expect(send.mock.calls.at(0)?.[1].body).toContain("no answer from https://rpc.example/…");
    expect(send.mock.calls.at(0)?.[1].body).not.toContain("my-api-key");
  });

  it("sends no longer text than Discord takes", () => {
    const send = vi.fn((_url: string, _init: { body: string }) => Promise.resolve(new Response()));
    vi.stubGlobal("fetch", send);
    new Alerts({ log, webhook: "https://hooks.example/abc", origin: "test publisher" }).raise("EPOCH_HELD", "0".repeat(5_000));
    const { content } = JSON.parse(send.mock.calls.at(0)?.[1].body ?? "") as { content: string };
    expect(content).toMatch(/^\[test publisher\] high: EPOCH_HELD\. 0+$/);
    expect(content).toHaveLength(2_000);
  });

  it("does not let many alarms of one kind push out another one, whichever that is", () => {
    const alerts = new Alerts({ log, webhook: null, origin: "test attester" });
    alerts.raise("ATTESTER_REJECTED", "epoch 7 failed A6");
    for (let i = 0; i < 50; i++) alerts.raise("EPOCH_HELD", `the next epoch of distributor ${i} waits`);
    expect(alerts.recent).toHaveLength(20);
    expect(alerts.recent.at(0)?.message).toBe("the next epoch of distributor 49 waits");
    expect(alerts.recent.at(-1)?.code).toBe("ATTESTER_REJECTED");
    // A stranger can cause these as often as they like, although each one matters.
    for (let i = 0; i < 50; i++) alerts.raise("ATTESTER_REJECTED", `epoch 1 of distributor ${i} failed A3`);
    const counts = Map.groupBy(alerts.recent, ({ code }) => code);
    expect([...counts].map(([code, { length }]) => [code, length])).toEqual([["ATTESTER_REJECTED", 10], ["EPOCH_HELD", 10]]);
    alerts.raise("UNEXPECTED_PROPOSAL", "epoch 7 was proposed with our key");
    for (let i = 50; i < 100; i++) alerts.raise("ATTESTER_REJECTED", `epoch 1 of distributor ${i} failed A3`);
    expect(alerts.recent.map(({ code }) => code)).toContain("UNEXPECTED_PROPOSAL");
  });
});
