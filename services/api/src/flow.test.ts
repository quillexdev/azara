import { setTimeout as sleep } from "node:timers/promises";
import { AzaraError } from "@azara/protocol";
import { describe, expect, it, vi } from "vitest";
import { createCache, createLoader, createQueue, fromChain } from "./flow.ts";

const down = () => Promise.reject(new Error("the RPC is down"));

describe("an answer from the chain", () => {
  it("is passed on", async () => {
    expect(await fromChain(Promise.resolve(7))).toBe(7);
  });

  it("becomes UPSTREAM_UNAVAILABLE when it fails or takes too long", async () => {
    await expect(fromChain(down())).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE", cause: new Error("the RPC is down") });
    await expect(fromChain(sleep(1_000), 10)).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
  });

  it("keeps an error that already is one of the API's", async () => {
    await expect(fromChain(Promise.reject(new AzaraError("TOKEN_NOT_ELIGIBLE")))).rejects.toMatchObject({ code: "TOKEN_NOT_ELIGIBLE" });
    await expect(fromChain(Promise.reject(new AzaraError("BLOCK_NOT_FOUND")))).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
  });
});

describe("a cache", () => {
  it("loads once for everybody who asks at the same time, and again after a while", async () => {
    const load = vi.fn(async (value: number) => await sleep(20, value));
    const cache = createCache<number>({ size: 10, keepMs: () => 50 });
    expect(await Promise.all([1, 2, 3].map((value) => cache("a", () => load(value))))).toEqual([1, 1, 1]);
    expect(await cache("a", () => load(4))).toBe(1);
    expect(await cache("b", () => load(5))).toBe(5);
    await sleep(60);
    expect(await cache("a", () => load(6))).toBe(6);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("lets the value say how long it lasts", async () => {
    const cache = createCache<boolean>({ size: 10, keepMs: (value) => (value ? 60_000 : 0) });
    expect(await cache("a", () => Promise.resolve(false))).toBe(false);
    expect(await cache("a", () => Promise.resolve(true))).toBe(true);
    expect(await cache("a", () => Promise.resolve(false))).toBe(true);
  });

  it("does not remember a failure", async () => {
    const cache = createCache<number>({ size: 10, keepMs: () => 60_000 });
    const both = [cache("a", down), cache("a", () => Promise.resolve(1))];
    await expect(both[0]).rejects.toThrow("the RPC is down");
    await expect(both[1]).rejects.toThrow("the RPC is down");
    expect(await cache("a", () => Promise.resolve(2))).toBe(2);
  });

  it("forgets the oldest value when it is full", async () => {
    const cache = createCache<number>({ size: 2, keepMs: () => 60_000 });
    for (const [i, key] of ["a", "b", "c"].entries()) await cache(key, () => Promise.resolve(i));
    expect(await cache("b", () => Promise.resolve(9))).toBe(1);
    expect(await cache("a", () => Promise.resolve(9))).toBe(9);
  });
});

describe("a queue", () => {
  it("runs a few tasks at a time, lets some wait and turns the rest away", async () => {
    const inTurn = createQueue({ parallel: 2, longest: 3, each: 9 });
    let running = 0;
    let most = 0;
    const task = async () => {
      running += 1;
      most = Math.max(most, running);
      await sleep(10);
      running -= 1;
    };
    const results = await Promise.allSettled(Array.from({ length: 7 }, () => inTurn("a", task)));
    expect(results.map(({ status }) => status)).toEqual([...Array<string>(5).fill("fulfilled"), "rejected", "rejected"]);
    expect(results[6]).toMatchObject({ reason: { code: "UPSTREAM_UNAVAILABLE" } });
    expect(most).toBe(2);
    expect(await inTurn("a", () => Promise.resolve("again"))).toBe("again");
  });

  it("has a place for everybody else when somebody wants all of them", async () => {
    const inTurn = createQueue({ parallel: 1, longest: 9, each: 2 });
    const task = () => sleep(10, "done");
    const greedy = Array.from({ length: 5 }, () => inTurn("a", task));
    const results = await Promise.allSettled([...greedy, inTurn("b", task), inTurn("b", down)]);
    const refused = { status: "rejected", reason: { code: "RATE_LIMITED", seconds: 30 } };
    const done = { status: "fulfilled", value: "done" };
    expect(results).toMatchObject([done, done, refused, refused, refused, done, { reason: { message: "the RPC is down" } }]);
    // Every task has given its place back, however it ended.
    for (const visitor of ["a", "b"]) expect(await Promise.all([inTurn(visitor, task), inTurn(visitor, task)])).toEqual(["done", "done"]);
  });

  it("goes on after a task that failed", async () => {
    const inTurn = createQueue({ parallel: 1, longest: 5, each: 5 });
    const results = await Promise.allSettled([inTurn("a", down), inTurn("a", down), inTurn("a", () => Promise.resolve(3))]);
    expect(results.map(({ status }) => status)).toEqual(["rejected", "rejected", "fulfilled"]);
  });
});

describe("a loader", () => {
  it("collects what is asked for while a load is running", async () => {
    const loadMany = vi.fn(async (keys: number[]) => await sleep(10, keys.map((key) => key * 2)));
    const load = createLoader(loadMany, 3);
    expect(await Promise.all([1, 2, 3, 4, 5].map(load))).toEqual([2, 4, 6, 8, 10]);
    expect(loadMany.mock.calls).toEqual([[[1]], [[2, 3, 4]], [[5]]]);
  });

  it("fails only for those whose load failed", async () => {
    const load = createLoader((keys: number[]) => (keys.includes(1) ? down() : Promise.resolve(keys)), 1);
    const results = await Promise.allSettled([load(1), load(2)]);
    expect(results.map(({ status }) => status)).toEqual(["rejected", "fulfilled"]);
  });
});
