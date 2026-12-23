import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Address, Hex } from "@azara/protocol";
import { createPublicClient, decodeFunctionData, encodeAbiParameters, encodeFunctionResult, http, multicall3Abi, pad, toHex } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import { createReader } from "./clients.ts";
import { ask } from "./strangers.ts";
import type { Question } from "./strangers.ts";
import { decodeNumber, readToken } from "./token.ts";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const GREEDY: Address = "0x00000000000000000000000000000000000000fe";
const HONEST: Address = "0x00000000000000000000000000000000000000aa";
const word = (value: bigint | number) => pad(toHex(value), { size: 32 });
const text = (value: string) => encodeAbiParameters([{ type: "string" }], [value]);

type Reply = { status: number; body?: unknown };
/** An RPC with contracts that answer by selector. A call that reaches the greedy one runs out of gas as a whole. */
async function serve(answers: Record<string, Hex>, special?: (method: string, sizes: number[]) => Reply | undefined) {
  const sizes: number[] = [];
  const server = createServer((request, response) => {
    let sent = "";
    request.on("data", (part: Buffer) => { sent += part.toString(); });
    request.on("end", () => {
      const { method, params } = JSON.parse(sent) as { method: string; params: [{ data: Hex }] };
      const reply = (body: unknown, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, ...(body as object) }));
      const unusual = special?.(method, sizes);
      if (unusual !== undefined) return reply(unusual.body ?? {}, unusual.status);
      if (method === "eth_getCode") return reply({ result: "0x60" });
      const { args } = decodeFunctionData({ abi: multicall3Abi, data: params[0].data });
      const [calls] = args as unknown as [readonly { target: Hex; callData: Hex }[]];
      sizes.push(calls.length);
      if (calls.some(({ target }) => target.toLowerCase() === GREEDY)) return reply({ error: { code: -32000, message: "out of gas" } });
      const results = calls.map(({ callData }) => ({ success: answers[callData.slice(0, 10)] !== undefined, returnData: answers[callData.slice(0, 10)] ?? "0x" }));
      return reply({ result: encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: results }) });
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const client = createReader({ chainId: 46630, urls: [url], requestsPerSecond: 1_000 });
  return { client, sizes, /** Asks only once, which saves the pauses. */ hasty: createPublicClient({ transport: http(url, { retryCount: 0 }) }) };
}

const TOKEN_ANSWERS = { "0x18160ddd": word(1_000n), "0x70a08231": word(5n), "0x313ce567": word(18), "0x95d89b41": text("ROSE"), "0x06fdde03": text("Rose") };

describe("ask", () => {
  it("gets every answer although one contract uses up all the gas", async () => {
    const { client, sizes } = await serve(TOKEN_ANSWERS);
    const questions = Array.from({ length: 8 }, (_, i): Question => ({ to: i === 5 ? GREEDY : HONEST, data: "0x18160ddd" }));
    const answers = await ask(client, questions);
    expect(answers.map(decodeNumber)).toEqual([1_000n, 1_000n, 1_000n, 1_000n, 1_000n, null, 1_000n, 1_000n]);
    expect(sizes).toEqual([8, 4, 4, 2, 1, 1, 2]);
  });

  it("fails when the RPC fails, and asks nothing without a question", async () => {
    const { client } = await serve({}, () => ({ status: 400 }));
    await expect(ask(client, [{ to: HONEST, data: "0x18160ddd" }])).rejects.toThrow();
    expect(await ask(client, [])).toEqual([]);
  });

  it.each([200, 500])("doesn't take an internal error of the RPC for a contract that says no, with status %i", async (status) => {
    const { hasty } = await serve(TOKEN_ANSWERS, () => ({ status, body: { error: { code: -32_603, message: "internal error" } } }));
    await expect(ask(hasty, [{ to: HONEST, data: "0x18160ddd" }])).rejects.toThrow("internal error");
  });

  it("fails on a chain without Multicall3, because that says nothing about any contract", async () => {
    const { client } = await serve({}, () => ({ status: 200, body: { result: "0x" } }));
    await expect(ask(client, [{ to: HONEST, data: "0x18160ddd" }])).rejects.toThrow();
  });
});

describe("readToken", () => {
  it("reads a token in one request, also one that returns 32 bytes for its name", async () => {
    const { client, sizes } = await serve({ ...TOKEN_ANSWERS, "0x06fdde03": toHex("Old Rose", { size: 32 }) });
    expect(await readToken(client, HONEST)).toEqual({ address: HONEST, symbol: "ROSE", name: "Old Rose", decimals: 18 });
    expect(sizes).toEqual([5]);
  });

  it("is null for a contract that gives no usable answer", async () => {
    const { "0x313ce567": _decimals, ...without } = TOKEN_ANSWERS;
    for (const answers of [without, { ...TOKEN_ANSWERS, "0x313ce567": word(2n ** 32n) }, { ...TOKEN_ANSWERS, "0x18160ddd": "0x01" as Hex }]) {
      const { client } = await serve(answers);
      expect(await readToken(client, HONEST)).toBeNull();
    }
    const { client } = await serve(TOKEN_ANSWERS);
    expect(await readToken(client, GREEDY)).toBeNull();
  });

  it("fails when the RPC fails, because that says nothing about the token", async () => {
    const { client } = await serve(TOKEN_ANSWERS, (method) => (method === "eth_call" ? { status: 400 } : undefined));
    await expect(readToken(client, HONEST)).rejects.toThrow();
  });
});
