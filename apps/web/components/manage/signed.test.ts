import "@/test/settings.ts";
import { profileRequest, retryRequest, SIGNATURE_TYPES, signatureDomain } from "@azara/protocol/api";
import { hashTypedData } from "viem";
import { describe, expect, test, vi } from "vitest";
import { settings } from "@/lib/config.ts";
import { profileMessage, readProfile, retryMessage } from "./signed.ts";

const DISTRIBUTOR = `0x${"0a".repeat(20)}` as const;
const signature = `0x${"5a".repeat(65)}` as const;
const profile = { name: "Rose Garden", description: "Shares trading fees with holders.", website: "https://rose.example/" };

describe("a profile", () => {
  test("is signed the way it will be shown", () => {
    const typed = { name: "  Rose \n Garden\u200b ", description: "Shares\ttrading fees\n\nwith holders.", website: " rose.example " };
    expect(readProfile(typed)).toEqual({ value: profile, problems: {} });
  });

  test("needs nothing but a name", () => {
    expect(readProfile({ name: "R", description: "", website: "" })).toEqual({ value: { name: "R", description: "", website: "" }, problems: {} });
    expect(readProfile({ name: " \u200b ", description: "", website: "" }).problems).toEqual({ name: "Enter a name." });
  });

  test("has the limits of the API", () => {
    const longest = { name: "n".repeat(40), description: "d".repeat(280), website: `https://rose.example/${"w".repeat(179)}` };
    expect(readProfile(longest)).toEqual({ value: longest, problems: {} });
    expect(profileRequest.safeParse({ ...longest, nonce: "1", deadline: 1, signature }).success).toBe(true);
    expect(readProfile({ name: "n".repeat(41), description: "d".repeat(281), website: `${longest.website}w` }).problems).toEqual({
      name: "Use at most 40 characters. This name has 41.",
      description: "Use at most 280 characters. This description has 281.",
      website: "Use at most 200 characters. This website has 201.",
    });
  });

  test.each([
    ["http://rose.example", "Use an address that starts with https://."], ["javascript:alert(1)", "Use an address that starts with https://."],
    ["rose garden", "This isn't the address of a website."], ["rose", "This isn't the address of a website."],
    ["https://me:secret@rose.example", "Leave the user name out of the address."],
  ])("refuses the website %s", (website, problem) => {
    expect(readProfile({ ...profile, website }).problems).toEqual({ website: problem });
  });
});

describe("a signature", () => {
  test("of a profile covers what the API checks", () => {
    const deadline = 1_800_000_300;
    const request = profileRequest.parse({ ...profile, nonce: "7", deadline, signature });
    expect(hashTypedData(profileMessage(DISTRIBUTOR, profile, "7", deadline))).toBe(hashTypedData({
      domain: signatureDomain(settings.chainId, DISTRIBUTOR), types: SIGNATURE_TYPES, primaryType: "Profile",
      message: { name: request.name, description: request.description, website: request.website, nonce: BigInt(request.nonce), deadline: BigInt(deadline) },
    }));
  });

  test("of an order to propose again names the period and the stopped epoch", () => {
    const deadline = 1_800_000_300;
    const request = retryRequest.parse({ periodStart: 1_790_000_000, nonce: "12", deadline, signature });
    expect(hashTypedData(retryMessage(DISTRIBUTOR, { periodStart: 1_790_000_000, epochId: 12 }, deadline))).toBe(hashTypedData({
      domain: signatureDomain(settings.chainId, DISTRIBUTOR), types: SIGNATURE_TYPES, primaryType: "Retry",
      message: { periodStart: BigInt(request.periodStart), nonce: 12n, deadline: BigInt(deadline) },
    }));
  });

  test.each([["right", 0], ["ten minutes slow", -600], ["ten minutes fast", 600]])("runs out in five minutes when the clock of this device is %s", async (_, error) => {
    const now = 1_800_000_000;
    vi.useFakeTimers({ now: (now + error) * 1_000 });
    vi.resetModules(); // each device is a visit of its own
    const [{ setChainTime }, { setServerTime }, { newDeadline }] = await Promise.all([
      import("@/lib/chain-time.ts"), import("@/lib/server-time.ts"), import("./signed.ts"),
    ]);
    setServerTime(now);
    setChainTime(now + 3_600); // A chain can run ahead of the day, and the API doesn't go by it.
    expect(newDeadline()).toBe(now + 300);
    vi.useRealTimers();
  });
});
