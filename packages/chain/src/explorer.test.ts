import type { Address } from "@azara/protocol";
import type { PublicClient } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { creationBlock, Explorer } from "./explorer.ts";

const TOKEN: Address = "0x00000000000000000000000000000000000000aa";
const HOUR_MS = 3_600_000;
const keepsState = {
  getBlockNumber: () => Promise.resolve(1_000n),
  getCode: ({ blockNumber }: { blockNumber: bigint }) => Promise.resolve(blockNumber >= 321n ? "0x01" : undefined),
} as unknown as PublicClient;
const forgets = { ...keepsState, getCode: () => Promise.reject(new Error("missing trie node")) } as unknown as PublicClient;

/** An explorer that always answers with this status. */
function explorerWith(status: number, body: unknown = {}): Explorer {
  vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify(body), { status })));
  return new Explorer("https://explorer.example/api/");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("creationBlock", () => {
  it("believes the explorer", async () => {
    const explorer = explorerWith(200, { result: [{ blockNumber: "77" }] });
    expect(await creationBlock(keepsState, TOKEN, explorer, { patient: true })).toBe(77n);
  });

  it("searches the old state when the explorer doesn't know, and otherwise starts with the first block", async () => {
    const unknown = explorerWith(200, { result: null });
    expect(await creationBlock(keepsState, TOKEN, unknown, { patient: true })).toBe(321n);
    expect(await creationBlock(forgets, TOKEN, unknown, { patient: true })).toBe(0n);
    expect(await creationBlock(forgets, TOKEN, null)).toBe(0n);
  });

  it("does not wait for an explorer that turns servers away", async () => {
    expect(await creationBlock(forgets, TOKEN, explorerWith(403), { patient: true })).toBe(0n);
  });

  it("waits an hour for one that is down, if it is asked to", async () => {
    vi.useFakeTimers({ now: 0 });
    const explorer = explorerWith(503);
    await expect(creationBlock(forgets, TOKEN, explorer, { patient: true })).rejects.toThrow("503");
    expect(await creationBlock(forgets, TOKEN, explorer)).toBe(0n);
    vi.setSystemTime(HOUR_MS - 1);
    await expect(creationBlock(forgets, TOKEN, explorer, { patient: true })).rejects.toThrow("503");
    vi.setSystemTime(HOUR_MS);
    expect(await creationBlock(forgets, TOKEN, explorer, { patient: true })).toBe(0n);
  });
});
