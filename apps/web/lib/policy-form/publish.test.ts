import "@/test/settings.ts";
import { hashPolicy } from "@azara/protocol";
import type { Policy } from "@azara/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError, STILL_READING, WALLET_TEXT } from "@/lib/errors.ts";
import { publishPolicy } from "./publish.ts";

const policy: Policy = {
  version: "azara-policy-1", mode: "fixed-split", chainId: "4663", asset: `0x${"00".repeat(20)}`, periodSeconds: "604800",
  minPool: "0", minAmount: "0", shares: [{ account: `0x${"11".repeat(20)}`, share: "1" }],
};
const stored = { policyHash: hashPolicy(policy) };
const busy = new ApiError("UPSTREAM_UNAVAILABLE", "still reading");

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("rules that the server has stored are known by the hash computed here", async () => {
  expect(await publishPolicy(policy, () => Promise.resolve(stored))).toBe(stored.policyHash);
});

test("another hash than the one computed here stops everything", async () => {
  const upload = vi.fn(() => Promise.resolve({ policyHash: `0x${"00".repeat(32)}` as const }));
  await expect(publishPolicy(policy, upload)).rejects.toThrow(WALLET_TEXT.otherRules);
  expect(upload).toHaveBeenCalledTimes(1);
});

test("while the server goes on reading the token, it is asked again", async () => {
  const upload = vi.fn().mockRejectedValueOnce(busy).mockRejectedValueOnce(busy).mockResolvedValue(stored);
  const published = publishPolicy(policy, upload);
  await vi.runAllTimersAsync();
  expect(await published).toBe(stored.policyHash);
  expect(upload).toHaveBeenCalledTimes(3);
});

test("but not forever", async () => {
  const upload = vi.fn().mockRejectedValue(busy);
  const published = expect(publishPolicy(policy, upload)).rejects.toThrow(STILL_READING);
  await vi.runAllTimersAsync();
  await published;
  expect(upload).toHaveBeenCalledTimes(4);
});

test("a refusal is final", async () => {
  const upload = vi.fn().mockRejectedValue(new ApiError("POLICY_INVALID", "minPool"));
  await expect(publishPolicy(policy, upload)).rejects.toMatchObject({ code: "POLICY_INVALID" });
  expect(upload).toHaveBeenCalledTimes(1);
});
