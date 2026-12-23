import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { describe, expect, it, vi } from "vitest";
import { rememberTokens } from "./follow.ts";

const hashOf = (i: number): Hex => `0x${i.toString(16).padStart(64, "0")}`;
const tokenOf = (i: number): Address => `0x${i.toString(16).padStart(40, "0")}`;
const common = { version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, periodSeconds: "3600", minPool: "1", minAmount: "0" } as const;
const holders = (token: Address): Policy => ({ ...common, mode: "holders-twab", token, exclude: [] });

/** Every policy names the token with the same number as its hash. */
const createRead = () => vi.fn((hash: Hex): Promise<Policy | null> => Promise.resolve(holders(tokenOf(Number(hash)))));

describe("the tokens of the policies", () => {
  it("are read once, however often somebody asks", async () => {
    const shares: Policy = { ...common, mode: "fixed-split", shares: [{ account: tokenOf(9), share: "1" }] };
    const read = createRead().mockResolvedValueOnce(shares);
    const find = rememberTokens(read);
    for (let round = 0; round < 3; round++) expect([await find(hashOf(1)), await find(hashOf(2))]).toEqual([null, tokenOf(2)]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("are asked for again while nobody has published the policy", async () => {
    const read = createRead().mockResolvedValueOnce(null);
    const find = rememberTokens(read);
    expect([await find(hashOf(1)), await find(hashOf(1))]).toEqual([null, tokenOf(1)]);
  });

  it("are forgotten when nobody has asked for the longest time and there are too many", async () => {
    const read = createRead();
    const find = rememberTokens(read);
    for (let i = 1; i <= 10_000; i++) await find(hashOf(i));
    await find(hashOf(1));
    await find(hashOf(10_001));
    expect(read).toHaveBeenCalledTimes(10_001);
    await find(hashOf(1));
    expect(read).toHaveBeenCalledTimes(10_001);
    expect(await find(hashOf(2))).toBe(tokenOf(2));
    expect(read).toHaveBeenCalledTimes(10_002);
  });
});
