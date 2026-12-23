import { describe, expect, test } from "vitest";
import { withSolidDates } from "@/test/dates.ts";
import {
  agoText, amountText, bpsText, bytesText, countdownText, countOf, countText, dateText, dayText, durationText,
  everyText, isoText, partText, percentText, periodText, shortHex,
} from "./format.ts";

const ETH = 18;
const wei = (text: string) => {
  const [whole = "", fraction = ""] = text.split(".");
  return BigInt(whole + fraction.padEnd(ETH, "0"));
};

describe("amounts", () => {
  test.each([
    ["0", "0", "0"],
    ["1", "1", "1"],
    ["1.5", "1.5", "1.5"],
    ["0.1", "0.1", "0.1"],
    ["0.123456789", "0.123456", "0.123456789"],
    ["1.99999999", "1.99999", "1.99999999"],
    ["1234.56789", "1,234.56", "1,234.56789"],
    ["999999.999999", "999,999", "999,999.999999"],
    ["0.000123456", "0.000123", "0.000123456"],
    ["0.000001", "0.000001", "0.000001"],
    ["0.000000999999", "<0.000001", "0.000000999999"],
    ["0.000000000000000001", "<0.000001", "0.000000000000000001"],
    ["100000", "100,000", "100,000"],
    ["1000000", "1M", "1,000,000"],
    ["1234567.89", "1.23456M", "1,234,567.89"],
    ["12345678", "12.3456M", "12,345,678"],
    ["420690000000000", "420.69T", "420,690,000,000,000"],
    ["123456789012345678", "123,456T", "123,456,789,012,345,678"],
    ["1234567890123456789", "1.23456e18", "1,234,567,890,123,456,789"],
  ])("writes %s as %s", (text, short, exact) => {
    expect(amountText(wei(text), ETH)).toEqual({ short, exact });
  });

  test("reads the text that the API sends", () => {
    expect(amountText("2500000", 6)).toEqual({ short: "2.5", exact: "2.5" });
  });

  test("handles an asset without decimals and one with more than 18", () => {
    expect(amountText(42n, 0)).toEqual({ short: "42", exact: "42" });
    expect(amountText(1n, 30).short).toBe("<0.000001");
  });

  test("never shows zero for something, and never more than six significant digits", () => {
    for (let exponent = 0; exponent < 30; exponent++) {
      for (const lead of [1n, 9n, 123_456_789n, 999_999_999n]) {
        const { short } = amountText(lead * 10n ** BigInt(exponent), ETH);
        expect(short).not.toBe("0");
        const digits = short.replace(/e\d+$/, "").replace(/[^0-9]/g, "").replace(/^0+/, "").replace(/0+$/, "");
        expect(digits.length).toBeLessThanOrEqual(6);
      }
    }
  });
});

test("counts are grouped and agree with their word", () => {
  expect(countText(1_204_000)).toBe("1,204,000");
  expect(countOf(1, "payout")).toBe("1 payout");
  expect(countOf(3, "payout")).toBe("3 payouts");
  expect(countOf(0, "address", "addresses")).toBe("0 addresses");
});

test.each([
  [0n, 10n, "0%"],
  [1n, 1_000n, "<1%"],
  [10n, 1_000n, "1%"],
  [995n, 1_000n, "99%"],
  [1_000n, 1_000n, "100%"],
  [0n, 0n, "0%"],
])("%s of %s is %s", (part, whole, text) => {
  expect(percentText(part, whole)).toBe(text);
});

test.each([
  [3_000, "30%"],
  [1_250, "12.5%"],
  [5, "0.05%"],
  [10_000, "100%"],
])("%s basis points are %s", (bps, text) => {
  expect(bpsText(bps)).toBe(text);
});

test.each([
  [0n, 3n, "0%"],
  [1n, 3n, "33.33%"],
  [2n, 3n, "66.66%"],
  [3n, 3n, "100%"],
  [1n, 10_000n, "0.01%"],
  [1n, 10_001n, "<0.01%"],
  [2n ** 200n, 2n ** 201n, "50%"],
  [0n, 0n, "0%"],
])("the part %s of %s is %s", (part, whole, text) => {
  expect(partText(part, whole)).toBe(text);
});

test.each([
  [1, "1 byte"],
  [999, "999 bytes"],
  [1_000, "1 KB"],
  [1_550, "1.6 KB"],
  [840_000, "840 KB"],
  [1_200_000, "1.2 MB"],
  [41_300_000, "41 MB"],
])("%s bytes are %s", (bytes, text) => {
  expect(bytesText(bytes)).toBe(text);
});

describe("times", () => {
  const at = Date.UTC(2026, 11, 3, 4, 5, 59) / 1_000;

  test("are always in UTC", () => {
    expect(dayText(at)).toBe("3\u00a0Dec\u00a02026");
    expect(dateText(at)).toBe("3\u00a0Dec\u00a02026, 04:05 UTC");
    expect(isoText(at)).toBe("2026-12-03T04:05:59.000Z");
  });

  test.each([
    ["a week", 7 * 86_400, "3 Dec 2026 to 10 Dec 2026"],
    ["a day", 86_400, "3 Dec 2026 to 4 Dec 2026"],
    ["an hour", 3_600, "3 Dec 2026, 04:05 to 05:05 UTC"],
    ["a minute", 60, "3 Dec 2026, 04:05 to 04:06 UTC"],
    ["20 hours, past midnight", 72_000, "3 Dec 2026, 04:05 to 4 Dec 2026, 00:05 UTC"],
  ])("a period of %s says when it begins and ends", (_, seconds, text) => {
    expect(periodText(at, at + seconds)).toBe(withSolidDates(text));
  });

  test.each([
    [0, "0 seconds"],
    [1, "1 second"],
    [90, "1 minute 30 seconds"],
    [600, "10 minutes"],
    [43_200, "12 hours"],
    [129_600, "1 day 12 hours"],
    [604_800, "7 days"],
    [2_592_000, "30 days"],
    [86_401, "1 day"],
  ])("%s seconds last %s", (seconds, text) => {
    expect(durationText(seconds)).toBe(text);
  });

  test.each([
    [60, "every minute"],
    [600, "every 10 minutes"],
    [3_600, "every hour"],
    [86_400, "every day"],
    [604_800, "every week"],
    [2_592_000, "every 30 days"],
  ])("a period of %s seconds happens %s", (seconds, text) => {
    expect(everyText(seconds)).toBe(text);
  });

  test.each([
    [-5, "0s"],
    [8, "8s"],
    [728, "12m 8s"],
    [15_128, "4h 12m 8s"],
    [187_920, "2d 4h 12m"],
    [172_800, "2d 0h 0m"],
  ])("a clock with %s seconds left shows %s", (seconds, text) => {
    expect(countdownText(seconds)).toBe(text);
  });

  test.each([
    [0, "just now"],
    [4, "just now"],
    [42, "42 seconds ago"],
    [60, "1 minute ago"],
    [10_900, "3 hours ago"],
    [172_800, "2 days ago"],
    [-30, "just now"],
  ])("%s seconds back is %s", (passed, text) => {
    expect(agoText(at - passed, at)).toBe(text);
  });
});

test("a hash keeps both ends", () => {
  expect(shortHex(`0x52fa${"0".repeat(56)}91c4`)).toBe("0x52fa…91c4");
});
