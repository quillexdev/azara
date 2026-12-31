import "@/test/settings.ts";
import type { Hex } from "@azara/protocol";
import { splitterAbi } from "@azara/protocol/abi";
import { createPublicClient, custom, decodeFunctionData, encodeFunctionResult, multicall3Abi } from "viem";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { chain } from "@/lib/chain.ts";
import { readHeld } from "./held.ts";
import type { Held } from "./held.ts";

const [ONE, TWO] = [`0x${"01".repeat(20)}`, `0x${"02".repeat(20)}`] as const;
const HELD = new Map<string, Held>([
  [ONE, { owed: 3n * 10n ** 48n, totalReceived: 4n * 10n ** 48n, totalShared: 10n ** 48n }],
  [TWO, { owed: 0n, totalReceived: 1n, totalShared: 1n }],
]);

/** A node that knows no block of its own for the first `silent` questions. */
function node(silent = 0) {
  const asked: unknown[] = [];
  const answer = ({ data }: { data: Hex }): Hex => {
    const { args } = decodeFunctionData({ abi: multicall3Abi, data });
    const calls = args[0] as readonly { target: Hex; callData: Hex }[];
    const result = calls.map(({ target, callData }) => {
      const { functionName } = decodeFunctionData({ abi: splitterAbi, data: callData });
      const result = HELD.get(target.toLowerCase())?.[functionName as keyof Held] ?? 0n;
      return { success: true, returnData: encodeFunctionResult({ abi: splitterAbi, functionName: "owed", result }) };
    });
    return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result });
  };
  const request = ({ method, params }: { method: string; params: readonly never[] }) => {
    asked.push([method, params[1]]);
    if (asked.length <= silent) return Promise.reject(Object.assign(new Error("header not found"), { code: -32000 }));
    return Promise.resolve(answer(params[0] as never));
  };
  return { asked, client: createPublicClient({ chain, transport: custom({ request }), batch: { multicall: true } }) };
}

describe("what splitters hold", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const settled = async <T>(question: Promise<T>) => {
    const answer = question.then((value) => ({ value }), (error: unknown) => ({ error }));
    await vi.runAllTimersAsync();
    return await answer;
  };

  test("comes from one question, however many there are", async () => {
    const { client, asked } = node();
    expect(await settled(readHeld(client, [ONE, TWO]))).toEqual({ value: HELD });
    expect(asked).toEqual([["eth_call", "latest"]]);
  });

  test("comes from the block of a receipt, also when the next node doesn't know it yet", async () => {
    const { client, asked } = node(4);
    expect(await settled(readHeld(client, [TWO], 16n))).toEqual({ value: new Map([[TWO, HELD.get(TWO)]]) });
    expect(asked).toEqual(Array.from({ length: 5 }, () => ["eth_call", "0x10"]));
  });

  test("is asked for once when the page refreshes anyway, and not for ever", async () => {
    const [quiet, lost] = [node(1), node(5)];
    expect(await settled(readHeld(quiet.client, [ONE]))).toHaveProperty("error");
    expect(quiet.asked).toHaveLength(1);
    expect(await settled(readHeld(lost.client, [ONE], 16n))).toHaveProperty("error");
    expect(lost.asked).toHaveLength(5);
  });
});
