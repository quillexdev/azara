import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { chainById, createPacer, createReader } from "./clients.ts";

const servers: Server[] = [];

/** An RPC that answers every request with `result`, or with a status when that is a number. */
async function serve(result: string | number) {
  let requests = 0;
  const server = createServer((_, response) => {
    requests += 1;
    if (typeof result === "number") {
      response.writeHead(result).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, count: () => requests };
}

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

describe("createPacer", () => {
  it("spreads callers evenly and keeps their order", async () => {
    const pace = createPacer(50);
    const startedAt = performance.now();
    const order: number[] = [];
    await Promise.all(Array.from({ length: 10 }, async (_, i) => {
      await pace();
      order.push(i);
    }));
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(performance.now() - startedAt).toBeGreaterThan(170); // nine gaps of 20 ms
  });

  it("does not let quiet time add up to a burst", async () => {
    const pace = createPacer(20);
    await pace();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const startedAt = performance.now();
    await Promise.all([pace(), pace(), pace()]);
    expect(performance.now() - startedAt).toBeGreaterThan(95);
  });
});

describe("createReader", () => {
  it("asks the next RPC when the first one fails", async () => {
    const [broken, healthy] = [await serve(500), await serve("0xb626")];
    const reader = createReader({ chainId: 46630, urls: [broken.url, healthy.url], requestsPerSecond: 1_000 });
    expect(await reader.getChainId()).toBe(46630);
    expect(broken.count()).toBeGreaterThan(0);
  });

  it("fails when every RPC fails", async () => {
    const broken = await serve(500);
    const reader = createReader({ chainId: 46630, urls: [broken.url], requestsPerSecond: 1_000 });
    await expect(reader.getChainId()).rejects.toThrow();
  }, 15_000);

  it("knows only the two Robinhood chains", () => {
    expect(chainById(4663).name).toBe("Robinhood Chain");
    expect(() => chainById(1)).toThrow("not supported");
  });
});
