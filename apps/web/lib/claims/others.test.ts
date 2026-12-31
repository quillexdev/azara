import "@/test/settings.ts";
import type { Address } from "@azara/protocol";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "@/lib/api.ts";
import { ApiError } from "@/lib/errors.ts";
import { askForClaims } from "./others.ts";
import type { Payout } from "./payouts.ts";

const [ROSE, ACCOUNT, STRANGER]: [Address, Address, Address] = [`0x${"0a".repeat(20)}`, `0x${"0b".repeat(20)}`, `0x${"0c".repeat(20)}`];
const ETH = { address: `0x${"00".repeat(20)}`, symbol: "ETH", name: "Ether", decimals: 18 } as const;
const { signal } = new AbortController();

const payouts = Array.from({ length: 25 }, (_, index): Payout => ({
  distributor: ROSE, distributorName: "Rose Garden", asset: ETH, epochId: index + 1, status: "claimable", amount: "5",
  claimableAt: 1_800_000_000, expiresAt: null, proof: [], claim: null,
}));
const claimIn = (epochId: number) => ({ txHash: `0x${String(epochId).padStart(64, "0")}`, sentTo: STRANGER, at: 1_800_000_100 } as const);

/** Stands in for the API. Without a claim, it doesn't know the transaction yet. */
function answer(claimOf: (epochId: number) => Payout["claim"]) {
  return vi.spyOn(api, "payouts").mockImplementation(async (_, epochId) => await Promise.resolve({
    items: [{ account: ACCOUNT, weight: "1", amount: "5", treeIndex: 0, claim: claimOf(epochId) }], nextCursor: null, asOfBlock: "10", asOfTime: 1_800_000_200,
  }));
}

/** Asks as often as this, the way the page does. What is found isn't asked about again. */
async function askTimes(times: number) {
  const [asked, found] = [new Map<string, number>(), new Map<number, Payout["claim"]>()];
  const onFound = (payout: Payout, claim: Payout["claim"]) => { found.set(payout.epochId, claim); };
  for (let time = 0; time < times; time += 1) {
    await askForClaims({ account: ACCOUNT, payouts: payouts.filter(({ epochId }) => !found.has(epochId)), asked, onFound, signal }).catch(() => undefined);
  }
  return found;
}

afterEach(() => { vi.restoreAllMocks(); });

test("asks about each payout by itself, and says which transaction paid it", async () => {
  const ask = answer((epochId) => (epochId === 2 ? null : claimIn(epochId)));
  const found = await askTimes(1);
  expect(ask.mock.calls.map(([distributor, epochId, query]) => [distributor, epochId, query])).toEqual(
    payouts.slice(0, 10).map(({ epochId }) => [ROSE, epochId, { account: ACCOUNT }]),
  );
  expect([...found]).toEqual([1, 3, 4, 5, 6, 7, 8, 9, 10].map((epochId) => [epochId, claimIn(epochId)]));
});

test("payouts without an answer hold up no other", async () => {
  answer((epochId) => {
    if (epochId <= 10) throw new ApiError("UNREACHABLE", "the API doesn't answer");
    return claimIn(epochId);
  });
  expect([...(await askTimes(3)).keys()]).toEqual(payouts.slice(10).map(({ epochId }) => epochId));
});
