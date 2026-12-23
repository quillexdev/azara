import type { TransferStore } from "@azara/chain/balances";
import { hashPolicy, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Policy, Transfer } from "@azara/protocol";
import { describe, expect, it } from "vitest";
import { computeOrder } from "./build.ts";

const address = (byte: string): Address => `0x${byte.repeat(20)}`;
const [HOLDER, EXCLUDED] = [address("a1"), address("c0")];
const window = { startBlock: 100n, endBlock: 200n };
/** The minimum payout is more than the whole pool, so nobody reaches it. */
const policy: Policy = {
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "holders-twab", token: address("70"), exclude: [EXCLUDED],
  periodSeconds: "86400", minPool: "100", minAmount: "1001",
};
const order = { distributor: address("d1"), epochId: 1n, policy, policyHash: hashPolicy(policy), periodStart: 0n, periodEnd: 86_400n, pool: 1_000n };

const storeWith = (transfers: readonly Transfer[]) => ({
  read: (work: (view: unknown) => Promise<unknown>) => work({
    stored: () => Promise.resolve({ from: 0n, next: window.endBlock }),
    opening: () => Promise.resolve(new Map()),
    count: () => Promise.resolve(transfers.length),
    async *transfers(_token: Address, first: bigint, end: bigint) {
      yield await Promise.resolve(transfers.filter(({ block }) => block >= first && block < end));
    },
  }),
}) as unknown as TransferStore;

type Move = [block: bigint, from: Address, to: Address];

describe("an epoch that would pay nobody", () => {
  const [nobody, tooHigh] = ["nobody held the token, or only excluded accounts did", "nobody reaches the minimum payout"];
  const others: Move = [50n, ZERO_ADDRESS, EXCLUDED];
  const holder: Move = [50n, ZERO_ADDRESS, HOLDER];

  it.each<[when: string, reason: string, moves: Move[]]>([
    ["there are no tokens yet", nobody, []],
    ["only an excluded account has some", nobody, [others]],
    ["somebody passes them on within the same block", nobody, [others, [150n, EXCLUDED, HOLDER], [150n, HOLDER, EXCLUDED]]],
    ["the last holder sells in the first block", nobody, [holder, [100n, HOLDER, EXCLUDED]]],
    ["the last holder sells one block later", tooHigh, [holder, [101n, HOLDER, EXCLUDED]]],
    ["somebody buys in the last block", tooHigh, [others, [199n, EXCLUDED, HOLDER]]],
  ])("says why when %s", async (_when, message, moves) => {
    const store = storeWith(moves.map(([block, from, to], logIndex) => ({ block, logIndex, from, to, amount: 5n })));
    await expect(computeOrder({ store, chainId: 46_630, maxTransfers: 100 }, order, window)).rejects.toMatchObject({ code: "NO_RECIPIENTS", message });
  });
});
