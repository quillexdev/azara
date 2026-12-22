import { freePort } from "@azara/chain/testing/ports";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { Alerts } from "./alerts.ts";
import { readEnv } from "./env.ts";
import { startHealthServer } from "./health.ts";
import { censor, createLogger } from "./log.ts";
import { isSignedRequest, signRequest } from "./peer.ts";
import { repeat } from "./repeat.ts";

const log = createLogger("test", "test", "0000000");
log.level = "silent";
afterEach(() => void vi.unstubAllGlobals());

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
