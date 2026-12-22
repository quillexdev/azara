import type { Hex } from "@azara/protocol";
import { RpcRequestError } from "viem";
import type { PublicClient } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addressToTopic, parseTransfer, readLogs, transferTopics } from "./logs.ts";
import type { Log } from "./logs.ts";

/** Every pause that the code asks for. None of them takes any time here. */
const pauses = vi.hoisted((): number[] => []);
vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number) => {
    pauses.push(ms);
    return Promise.resolve();
  },
}));
beforeEach(() => {
  pauses.length = 0;
});

type Filter = { fromBlock: Hex; toBlock: Hex };

const [TRANSFER] = transferTopics() as [Hex];
const ALICE = `0x${"a1".repeat(20)}` as const;
const BOB = `0x${"b0".repeat(20)}` as const;

const refusal = (message: string, code = -32_000) => new RpcRequestError({ body: {}, error: { code, message }, url: "https://rpc.example" });

/** A chain with one log in every block that `step` divides, served by an RPC with limits. */
function fakeClient(limits: { blocks?: bigint; logs?: number; step?: bigint; brokenFrom?: bigint }) {
  const { step = 1n } = limits;
  const queries: { from: bigint; to: bigint; refused: boolean }[] = [];
  const request = ({ params }: { params: [Filter] }) => {
    const from = BigInt(params[0].fromBlock);
    const to = BigInt(params[0].toBlock);
    const first = ((from + step - 1n) / step) * step;
    const count = first > to ? 0 : Number((to - first) / step) + 1;
    const refused =
      (limits.blocks !== undefined && to - from + 1n > limits.blocks) ||
      (limits.logs !== undefined && count > limits.logs) ||
      (limits.brokenFrom !== undefined && to >= limits.brokenFrom);
    queries.push({ from, to, refused });
    if (refused) return Promise.reject(refusal("range too large"));
    const logs = Array.from({ length: count }, (_, i) => ({
      address: ALICE, blockNumber: `0x${(first + BigInt(i) * step).toString(16)}`, blockHash: "0x00", logIndex: "0x0",
      transactionHash: "0x00", topics: [], data: "0x",
    }));
    return Promise.resolve(logs.reverse()); // an RPC may answer in any order
  };
  return { client: { request } as unknown as PublicClient, queries };
}

async function collect(client: PublicClient, fromBlock: bigint, toBlock: bigint) {
  const blocks: bigint[] = [];
  const progress: bigint[] = [];
  await readLogs(client, { fromBlock, toBlock }, (logs, upTo) => {
    blocks.push(...logs.map(({ blockNumber }) => blockNumber));
    progress.push(upTo);
    return Promise.resolve();
  });
  return { blocks, progress };
}

const range = (from: bigint, to: bigint, step = 1n) =>
  Array.from({ length: Number((to - from) / step) + 1 }, (_, i) => from + BigInt(i) * step);

describe("readLogs", () => {
  it.each([
    ["no limit", {}],
    ["100 blocks per query", { blocks: 100n }],
    ["2,000 blocks per query", { blocks: 2_000n }],
    ["1,500 logs per query", { logs: 1_500 }],
  ])("delivers every log once and in order with %s", async (_, limits) => {
    const { client } = fakeClient({ ...limits, step: 5n });
    const { blocks, progress } = await collect(client, 10n, 60_000n);
    expect(blocks).toEqual(range(10n, 60_000n, 5n));
    expect(progress.at(-1)).toBe(60_000n);
    expect(progress).toEqual([...progress].sort((a, b) => (a < b ? -1 : 1)));
  });

  it("learns the limit instead of running into it again and again", async () => {
    const { client, queries } = fakeClient({ blocks: 2_000n, step: 1_000n });
    await collect(client, 0n, 2_000_000n);
    const refused = queries.filter((query) => query.refused).length;
    expect(refused / queries.length).toBeLessThan(0.05);
    // At best 1,000 queries are needed. Staying close to the limit keeps it near that.
    expect(queries.length).toBeLessThan(1_300);
  });

  it("remembers what it learned for the next call", async () => {
    const { client, queries } = fakeClient({ blocks: 100n, step: 50n });
    await collect(client, 0n, 5_000n);
    queries.length = 0;
    await collect(client, 5_001n, 6_000n);
    expect(queries.filter((query) => query.refused).length).toBeLessThanOrEqual(1);
  });

  /** An RPC with the limits of the one for mainnet. `busy` has a log in every block of its range, and nothing else has any. */
  function mainnetLike(busy: { address: Hex; from: bigint; to: bigint }) {
    const queries: { address: Hex; blocks: bigint; refused: boolean }[] = [];
    const request = ({ params }: { params: [Filter & { address: Hex }] }) => {
      const [{ address }] = params;
      const [from, to] = [BigInt(params[0].fromBlock), BigInt(params[0].toBlock)];
      const first = from > busy.from ? from : busy.from;
      const last = to < busy.to ? to : busy.to;
      const count = address === busy.address && last >= first ? Number(last - first) + 1 : 0;
      const refused = to - from + 1n > 10_000_000n || count > 10_000;
      queries.push({ address, blocks: to - from + 1n, refused });
      if (refused) return Promise.reject(refusal("limit exceeded"));
      return Promise.resolve(Array.from({ length: count }, (_, i) => ({
        address, blockNumber: `0x${(first + BigInt(i)).toString(16)}`, blockHash: "0x00", logIndex: "0x0", transactionHash: "0x00", topics: [], data: "0x",
      })));
    };
    return { client: { request } as unknown as PublicClient, queries };
  }
  const count = async (client: PublicClient, address: Hex, toBlock: bigint) => {
    let logs = 0;
    await readLogs(client, { address, fromBlock: 0n, toBlock }, (part) => {
      logs += part.length;
      return Promise.resolve();
    });
    return logs;
  };

  it("reads a quiet contract quickly, also right after a busy one", async () => {
    const { client, queries } = mainnetLike({ address: ALICE, from: 0n, to: 1_000_000n });
    expect(await count(client, ALICE, 500_000n)).toBe(500_001);
    queries.length = 0;
    expect(await count(client, BOB, 150_000_000n)).toBe(0);
    expect(queries.length).toBeLessThan(30);
    expect(queries.filter(({ refused }) => refused)).toEqual([]);
  });

  it("goes back to long ranges once a busy stretch is over", async () => {
    const { client, queries } = mainnetLike({ address: ALICE, from: 60_000_000n, to: 60_100_000n });
    expect(await count(client, ALICE, 150_000_000n)).toBe(100_001);
    // 25 ranges for the quiet blocks and 20 for the busy ones are the least. Finding the edges costs the rest.
    expect(queries.length).toBeLessThan(100);
  });

  it("keeps away from the number of logs that an RPC refuses", async () => {
    const { client, queries } = mainnetLike({ address: ALICE, from: 0n, to: 2_000_000n });
    expect(await count(client, ALICE, 2_000_000n)).toBe(2_000_001);
    expect(queries.filter(({ refused }) => refused).length).toBeLessThanOrEqual(1);
    expect(queries.length).toBeLessThan(410);
  });

  it("does not trust an answer that may have been cut off", async () => {
    const { client, queries } = fakeClient({});
    const { blocks } = await collect(client, 0n, 29_999n);
    expect(blocks).toHaveLength(30_000);
    expect(queries.filter(({ from, to }) => to - from + 1n >= 10_000n).length).toBeGreaterThan(0);
  });

  it("gives up when even one block cannot be read, and keeps what came before", async () => {
    const { client } = fakeClient({ step: 10n, brokenFrom: 100n });
    const seen: bigint[] = [];
    await expect(
      readLogs(client, { fromBlock: 0n, toBlock: 200n }, (_, upTo) => {
        seen.push(upTo);
        return Promise.resolve();
      }),
    ).rejects.toThrow("range too large");
    expect(seen.at(-1)).toBe(99n);
    expect(pauses).toEqual([500, 1_000, 2_000]);
  });

  it("waits for an RPC that is too busy, and does not take that for a range that is too long", async () => {
    const { client, queries } = fakeClient({ step: 1_000n });
    const answer = client.request as unknown as (request: unknown) => Promise<unknown>;
    let refusals = 4;
    const request = (query: unknown) => (refusals-- > 0 ? Promise.reject(refusal("Too Many Requests", 429)) : answer(query));
    expect((await collect({ request } as unknown as PublicClient, 0n, 30_000n)).blocks).toHaveLength(31);
    expect(queries.map(({ from, to }) => to - from + 1n)).toEqual([10_000n, 20_001n]); // every range once, and none of them shorter
    expect(pauses).toEqual([3_000, 6_000, 9_000, 12_000]);

    const busy = { request: () => Promise.reject(refusal("Too Many Requests", 429)) } as unknown as PublicClient;
    await expect(collect(busy, 0n, 10n)).rejects.toThrow("Too Many Requests");
  });

  it("stops at once when the RPC doesn't answer anything", async () => {
    const asked: string[] = [];
    const request = ({ method }: { method: string }) => {
      asked.push(method);
      return Promise.reject(new Error("connection refused"));
    };
    await expect(collect({ request } as unknown as PublicClient, 0n, 10_000n)).rejects.toThrow("connection refused");
    expect(asked).toEqual(["eth_getLogs", "eth_blockNumber"]);
  });

  it("asks nothing for an empty range", async () => {
    const { client, queries } = fakeClient({});
    await collect(client, 5n, 4n);
    expect(queries).toEqual([]);
  });

  it("stops when it is told to", async () => {
    const { client } = fakeClient({});
    const query = { fromBlock: 0n, toBlock: 10n, signal: AbortSignal.abort() };
    await expect(readLogs(client, query, () => Promise.resolve())).rejects.toThrow();
  });
});

describe("parseTransfer", () => {
  const log = (from: Hex, to: Hex, amount: bigint): Log => ({
    address: ALICE, blockNumber: 7n, blockHash: "0x00", logIndex: 3, transactionHash: "0x00",
    topics: [TRANSFER, addressToTopic(from), addressToTopic(to)],
    data: `0x${amount.toString(16).padStart(64, "0")}`,
  });

  it("reads an ERC-20 transfer", () => {
    expect(parseTransfer(log(ALICE, BOB, 12n))).toEqual({ block: 7n, logIndex: 3, from: ALICE, to: BOB, amount: 12n });
  });

  it("leaves out what doesn't change a balance", () => {
    expect(parseTransfer(log(ALICE, BOB, 0n))).toBeNull();
    expect(parseTransfer(log(ALICE, ALICE, 5n))).toBeNull();
  });

  it("leaves out events with the same name and other fields", () => {
    const transfer = log(ALICE, BOB, 1n);
    expect(parseTransfer({ ...transfer, topics: [...transfer.topics, "0x01"] })).toBeNull();
    expect(parseTransfer({ ...transfer, topics: [TRANSFER], data: "0x" })).toBeNull();
  });
});
