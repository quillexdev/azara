import { ZERO_ADDRESS } from "@azara/protocol";
import type { EpochState } from "@azara/protocol/api";
import { expect, test } from "vitest";
import { payoutAnswer } from "./payout-answer.ts";

const ACCOUNT = "0x52fa8a7bd1c4e0f1a2b3c4d5e6f708192a3b91c4";
const epochOf = (status: EpochState) => ({
  recipients: 1_204, status, asset: { address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18 },
});

test("says what an address gets, however little or much", () => {
  const answer = (amount: string) => payoutAnswer(epochOf("open"), ACCOUNT, [{ amount }]);
  expect(answer("12300000000000000")).toBe("0x52Fa…91C4 has a payout of 0.0123 ETH in this epoch.");
  expect(answer("1")).toBe("0x52Fa…91C4 has a payout of less than 0.000001 ETH in this epoch.");
  expect(answer("3000000000000000000000000000000000000000000000000")).toBe("0x52Fa…91C4 has a payout of 3e30 ETH in this epoch.");
});

test("doesn't promise what nobody can claim", () => {
  const answer = (status: EpochState) => payoutAnswer(epochOf(status), ACCOUNT, [{ amount: "12300000000000000" }]);
  for (const status of ["proposed", "review"] as const) expect(answer(status)).toBe("0x52Fa…91C4 has a payout of 0.0123 ETH in this epoch, which isn't open yet.");
  for (const status of ["stale", "cancelled"] as const) expect(answer(status)).toBe("0x52Fa…91C4 has a payout of 0.0123 ETH in this epoch, which never opened.");
  for (const status of ["ended", "closed"] as const) expect(answer(status)).toBe("0x52Fa…91C4 has a payout of 0.0123 ETH in this epoch.");
});

test("names the address that gets nothing, and counts all payouts without one", () => {
  expect(payoutAnswer(epochOf("open"), ACCOUNT, [])).toBe("0x52Fa…91C4 has no payout in this epoch.");
  expect(payoutAnswer(epochOf("open"), undefined, [{ amount: "2" }, { amount: "1" }])).toBe("1,204 payouts, the largest first.");
});
