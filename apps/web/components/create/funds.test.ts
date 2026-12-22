import "@/test/settings.ts";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { createPublicClient, custom, decodeFunctionData, encodeAbiParameters, encodeFunctionData, erc20Abi } from "viem";
import { describe, expect, test } from "vitest";
import { chain } from "@/lib/chain.ts";
import { balanceOf, transferOf } from "./funds.ts";

const [USDG, TARGET]: [Address, Address] = [`0x${"d0".repeat(20)}`, `0x${"0a".repeat(20)}`];

const client = createPublicClient({
  chain,
  transport: custom({
    request: ({ method, params }: { method: string; params: readonly { to: Address; data: Hex }[] }) => Promise.resolve().then(() => {
      if (method === "eth_getBalance") return "0x7";
      expect(params[0]?.to).toBe(USDG);
      return encodeAbiParameters([{ type: "uint256" }], [9n]);
    }),
  }, { retryCount: 0 }),
});

describe("the payout asset", () => {
  test("is counted where it lives", async () => {
    expect(await balanceOf(client, ZERO_ADDRESS, TARGET)).toBe(7n);
    expect(await balanceOf(client, USDG, TARGET)).toBe(9n);
  });

  test("goes to the distributor, as ETH or as a token", () => {
    expect(transferOf(ZERO_ADDRESS, TARGET, 5n)).toEqual({ to: TARGET, value: 5n });
    const call = transferOf(USDG, TARGET, 5n);
    expect(call.to).toBe(USDG);
    if (call.abi === undefined) throw new Error("a token needs a call");
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: encodeFunctionData(call) });
    expect([functionName, ...(args ?? [])].map((value) => String(value).toLowerCase())).toEqual(["transfer", TARGET, "5"]);
  });
});
