import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { encodeErrorResult, parseAbi } from "viem";
import type { Hex } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chainById, createPacer, createReader, pacedHttp } from "./clients.ts";

const servers: Server[] = [];

/** An RPC that answers every request with `result`, with a revert, with a status when that is a number, or never when that is null. */
async function serve(result: string | number | { revert: Hex } | null) {
  let requests = 0;
  const server = createServer((_, response) => {
    requests += 1;
    if (result === null) return;
    if (typeof result === "number") {
      response.writeHead(result).end();
      return;
    }
    const answer = typeof result === "string" ? { result } : { error: { code: 3, message: "execution reverted", data: result.revert } };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, ...answer }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, count: () => requests };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    server.close();
    server.closeAllConnections();
  }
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

  it("leaves an RPC that hangs alone for a minute", async () => {
    const [hanging, healthy] = [await serve(null), await serve("0xb626")];
    const reader = createReader({ chainId: 46630, urls: [hanging.url, healthy.url], requestsPerSecond: 1_000, timeoutMs: 300 });
    for (let i = 0; i < 3; i++) expect(await reader.getChainId()).toBe(46630);
    expect([hanging.count(), healthy.count()]).toEqual([1, 3]);
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 61_000);
    expect(await reader.getChainId()).toBe(46630);
    expect(hanging.count()).toBe(2);
  });

  it("goes on asking the last RPC, because nobody else is left", async () => {
    const hanging = await serve(null);
    const chain = chainById(46630);
    const [last, first] = [false, true].map((hasReserve) => pacedHttp(hanging.url, 1_000, { timeoutMs: 100, hasReserve })({ chain }));
    const ask = async (transport: typeof last) => {
      await expect(transport?.request({ method: "eth_chainId" })).rejects.toThrow("took too long");
    };
    await ask(last);
    await ask(last);
    expect(hanging.count()).toBe(2);
    await ask(first);
    await ask(first);
    expect(hanging.count()).toBe(3);
  });

  it("takes the receipts of a full block, which are longer than any other answer may be", async () => {
    const full = await serve("x".repeat(30_000_000));
    const transport = pacedHttp(full.url, 1_000)({ chain: chainById(46630) });
    expect(await transport.request({ method: "eth_getBlockReceipts", params: ["0x1"] })).toHaveLength(30_000_000);
    await expect(transport.request({ method: "eth_getLogs", params: [{}] })).rejects.toThrow("exceeded the size limit");
  });

  it("asks an RPC for its chain first when nobody has checked it", async () => {
    const [other, right] = [await serve("0x1"), await serve("0xb626")];
    const [url, reserve] = [other.url, right.url];
    const reader = createReader({ chainId: 46630, urls: [url, reserve], unchecked: [url, reserve], requestsPerSecond: 1_000 });
    expect(await reader.getBlockNumber()).toBe(46630n);
    expect([other.count(), right.count()]).toEqual([1, 2]);
    expect(await reader.getBlockNumber()).toBe(46630n);
    expect([other.count(), right.count()]).toEqual([2, 3]);
  });

  it("fails when every RPC fails", async () => {
    const broken = await serve(500);
    const reader = createReader({ chainId: 46630, urls: [broken.url], requestsPerSecond: 1_000 });
    await expect(reader.getChainId()).rejects.toThrow();
  }, 15_000);

  it("never opens a URL that a contract names", async () => {
    const elsewhere = await serve("0x");
    const token = "0x00000000000000000000000000000000000000aa";
    const abi = parseAbi(["error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)"]);
    const args = [token, [`${elsewhere.url}/{sender}`], "0x", "0x00000000", "0x"] as const;
    const rpc = await serve({ revert: encodeErrorResult({ abi, errorName: "OffchainLookup", args }) });
    const reader = createReader({ chainId: 46630, urls: [rpc.url], requestsPerSecond: 1_000 });
    await expect(reader.call({ to: token, data: "0x18160ddd" })).rejects.toThrow();
    await expect(reader.call({ to: token, data: "0x18160ddd", batch: false })).rejects.toThrow();
    expect(elsewhere.count()).toBe(0);
  });

  it("knows only the two Robinhood chains", () => {
    expect(chainById(4663).name).toBe("Robinhood Chain");
    expect(() => chainById(1)).toThrow("not supported");
  });
});
