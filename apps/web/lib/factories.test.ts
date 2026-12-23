import "@/test/settings.ts";
import type { Address } from "@azara/protocol";
import { factoryAbi } from "@azara/protocol/abi";
import { createPublicClient, custom, encodeFunctionResult } from "viem";
import { afterEach, expect, test } from "vitest";
import { chain } from "./chain.ts";
import { settings } from "./config.ts";
import { isDistributor } from "./factories.ts";

const ACCOUNT: Address = `0x${"d1".repeat(20)}`;
const OLDER: Address = `0x${"01".repeat(20)}`;

/** What each factory answers. One without code answers nothing at all. */
const clientOf = (answers: Partial<Record<Address, boolean | "no code">>) => createPublicClient({
  chain,
  transport: custom({
    request: ({ params }: { params: readonly [{ to: Address }] }) => {
      const answer = answers[params[0].to];
      if (answer === undefined) return Promise.reject(new Error("fetch failed"));
      return Promise.resolve(answer === "no code" ? "0x" : encodeFunctionResult({ abi: factoryAbi, functionName: "isDistributor", result: answer }));
    },
  }, { retryCount: 0 }),
});

afterEach(() => {
  settings.olderFactories.length = 0;
});

test("a contract is Azara's when the factory has created it", async () => {
  expect(await isDistributor(clientOf({ [settings.factory]: true }), ACCOUNT)).toBe(true);
  expect(await isDistributor(clientOf({ [settings.factory]: false }), ACCOUNT)).toBe(false);
  expect(await isDistributor(clientOf({ [settings.factory]: "no code" }), ACCOUNT)).toBe(false);
});

test("one of a factory that was replaced still counts", async () => {
  settings.olderFactories.push(OLDER);
  expect(await isDistributor(clientOf({ [settings.factory]: false, [OLDER]: true }), ACCOUNT)).toBe(true);
  expect(await isDistributor(clientOf({ [settings.factory]: "no code", [OLDER]: true }), ACCOUNT)).toBe(true);
  expect(await isDistributor(clientOf({ [settings.factory]: false, [OLDER]: false }), ACCOUNT)).toBe(false);
});

test("a server that doesn't answer is no reason to call anything false", async () => {
  await expect(isDistributor(clientOf({}), ACCOUNT)).rejects.toThrow("fetch failed");
});
