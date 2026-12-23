import "@/test/settings.ts";
import { hashPolicy } from "@azara/protocol";
import type { Policy } from "@azara/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError, POLICY_FILE_TEXT, STILL_READING, WALLET_TEXT } from "@/lib/errors.ts";
import { MOST_FILE_BYTES, publishPolicy, readPolicyFile } from "./publish.ts";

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

test("a file holds the rules of a contract however it is written, as long as their hash is right", async () => {
  const reversed = Object.fromEntries(Object.entries(policy).reverse());
  for (const text of [JSON.stringify(policy), JSON.stringify(policy, null, 2), JSON.stringify(reversed, null, "\t")]) {
    expect(await readPolicyFile(new Blob([text]), stored.policyHash)).toEqual(policy);
  }
});

test("any other file is of no use, and the page says why", async () => {
  const other = JSON.stringify({ ...policy, periodSeconds: "86400" });
  await expect(readPolicyFile(new Blob([other]), stored.policyHash)).rejects.toThrow(POLICY_FILE_TEXT.otherRules);
  const long = JSON.stringify(policy) + " ".repeat(MOST_FILE_BYTES);
  for (const text of ["", "not JSON", "null", "[]", JSON.stringify({ ...policy, note: "mine" }), long]) {
    await expect(readPolicyFile(new Blob([text]), stored.policyHash), text.slice(0, 20)).rejects.toThrow(POLICY_FILE_TEXT.notRules);
  }
});
