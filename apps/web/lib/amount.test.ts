import { describe, expect, test } from "vitest";
import { readAmount, readPayment } from "./amount.ts";

describe("an amount", () => {
  test.each([["1.5", 6, 1_500_000n], [" 0.000001 ", 6, 1n], ["0", 18, 0n], ["12", 0, 12n], ["1000000000000", 18, 10n ** 30n]])(
    "%j with %i decimals is exact",
    (text, decimals, amount) => {
      expect(readAmount(text, decimals)).toEqual({ amount, problem: null });
    },
  );

  test.each([
    ["", 6, "Enter an amount."], ["  ", 6, "Enter an amount."], ["1,5", 6, "Enter a number such as 1.5."], ["-1", 6, "Enter a number such as 1.5."],
    ["1e3", 6, "Enter a number such as 1.5."], ["0.0000001", 6, "Use at most 6 decimal places."], ["9".repeat(80), 0, "The amount is too large."],
  ])("%j says what is wrong with it", (text, decimals, problem) => {
    expect(readAmount(text, decimals)).toEqual({ amount: null, problem });
  });
});

test("nobody sends nothing", () => {
  expect(readPayment("0.00", 6)).toEqual({ amount: null, problem: "Enter more than zero." });
  expect(readPayment("0.01", 6)).toEqual({ amount: 10_000n, problem: null });
  expect(readPayment("", 6).problem).toBe("Enter an amount.");
});
