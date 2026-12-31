import { ETH, USDG } from "@/test/samples.ts";
import { expect, test } from "vitest";
import { fundingCode } from "./funding-code.ts";

const TARGET = "0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed";

test("a wallet that scans the code for ETH gets the network as well", () => {
  expect(fundingCode(ETH.address, TARGET, 46_630)).toBe("ethereum:0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed@46630");
});

test("the code for a token holds nothing but the address, so no wallet can take it for a request of ETH", () => {
  expect(fundingCode(USDG.address, TARGET, 46_630)).toBe("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed");
});
