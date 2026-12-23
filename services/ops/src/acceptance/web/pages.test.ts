import { expect, it } from "vitest";
import { dateText, ETH, exactText, inUnits, lengthText, shortAddress } from "./pages.ts";

it("writes an amount with all of its digits, as the site does", () => {
  const dollars = { symbol: "StagingUSD", decimals: 6 };
  expect([0n, 1n, 1_000_000n, 4_321_987_654n, 1_234_567_000_000n].map((amount) => exactText(amount, dollars))).toEqual([
    "0 StagingUSD", "0.000001 StagingUSD", "1 StagingUSD", "4,321.987654 StagingUSD", "1,234,567 StagingUSD",
  ]);
  expect(exactText(1_000_000_000_007n, ETH)).toBe("0.000001000000000007 ETH");
});

it("writes a length in the largest unit that fits evenly", () => {
  expect([15n, 60n, 90n, 7_200n, 86_400n, 604_800n].map(lengthText)).toEqual(["15 seconds", "1 minute", "90 seconds", "2 hours", "1 day", "7 days"]);
  expect(inUnits(600n)).toEqual({ count: "10", unit: "minutes" });
});

it("writes a time in UTC, whatever the clock of this machine says", () => {
  expect(dateText(1_796_306_400n)).toBe("3 Dec 2026, 14:00 UTC");
  expect(dateText(1_798_070_459n)).toBe("24 Dec 2026, 00:00 UTC");
});

it("shortens an address, with the capital letters of its checksum", () => {
  expect(shortAddress("0x52fa1b0000000000000000000000000000009ac4")).toBe("0x52fA…9ac4");
});
