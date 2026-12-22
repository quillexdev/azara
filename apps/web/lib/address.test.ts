import { ZERO_ADDRESS } from "@azara/protocol";
import { describe, expect, test } from "vitest";
import { readAddress, readRecipient } from "./address.ts";

/** From EIP-55. */
const CHECKSUMMED = [
  "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359",
  "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB", "0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb",
];

describe("an address", () => {
  test.each(CHECKSUMMED)("%s is accepted as it is, in small and in large letters", (address) => {
    const small = address.toLowerCase();
    for (const text of [address, small, `0x${address.slice(2).toUpperCase()}`, `  ${address}\n`]) {
      expect(readAddress(text)).toEqual({ address: small, problem: null });
    }
  });

  test.each(CHECKSUMMED)("%s with one wrong digit is a typo", (address) => {
    const at = 2 + address.slice(2).search(/[0-9]/);
    const wrong = `${address.slice(0, at)}${address[at] === "1" ? "2" : "1"}${address.slice(at + 1)}`;
    expect(readAddress(wrong)).toEqual({ address: null, problem: "This address has a typo. Copy it again." });
  });

  test.each(["", "0x", "azara.eth", "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beae", "5aaeb6053f3e94c9b9a09f33669435e7ef1beaed", "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed, 5"])(
    "%j is refused",
    (text) => {
      expect(readAddress(text).address).toBeNull();
    },
  );
});

test("nobody can receive anything at the zero address", () => {
  expect(readAddress(ZERO_ADDRESS).address).toBe(ZERO_ADDRESS);
  expect(readRecipient(ZERO_ADDRESS).problem).toMatch(/zero address/);
  expect(readRecipient(CHECKSUMMED[0] ?? "").problem).toBeNull();
});
