import { withSolidDates } from "@/test/dates.ts";
import { ETH, PRODUCTION, ROSE, ROSE_CHECK, USDG } from "@/test/samples.ts";
import { describe, expect, test } from "vitest";
import { NO_ENTRIES } from "./create.ts";
import type { CreateContext, CreateEntries } from "./create.ts";
import { describeEntries } from "./describe.ts";
import { NO_POLICY } from "./policy.ts";

const [OWNER, OTHER] = ["0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222"] as const;
const context: CreateContext = { config: PRODUCTION, check: ROSE_CHECK, now: Date.UTC(2026, 11, 23, 14) / 1_000, wallet: OWNER };
const facts = (changes: Partial<CreateEntries>, other: Partial<CreateContext> = {}) =>
  Object.fromEntries(describeEntries({ ...NO_ENTRIES, asset: ETH.address, ...changes }, { ...context, ...other }).map(({ label, text }) => [label, text]));

describe("the summary", () => {
  test("starts with the asset, because every amount depends on it", () => {
    expect(describeEntries(NO_ENTRIES, context)).toEqual([{ step: 0, label: "Payout asset", text: "Not set yet" }]);
  });

  test("shows the suggestions that count as long as nobody changes them", () => {
    expect(facts({ policy: { ...NO_POLICY, mode: "holders-twab", token: ROSE } })).toEqual({
      "Payout asset": "ETH", Recipients: "Holders of ROSE", Period: "Every week", "First period starts": withSolidDates("24 Dec 2026, 00:00 UTC"),
      "Minimum pool": "0.01 ETH", "Minimum payout": "0.000001 ETH", "Review period": "1 day", "Claim window": "90 days",
      Splitter: "None", Owner: "0x1111…1111",
    });
  });

  test("shows what is typed, and what is still missing", () => {
    const shown = facts({
      policy: { ...NO_POLICY, mode: "fixed-split", shares: `${OWNER}, 1\n${OTHER}, 2`, minPool: "0.5" }, start: "", review: { count: "", unit: 1 },
      hasSplitter: true, sharePercent: "12.5", beneficiary: OTHER, owner: "0x12",
    });
    expect(shown).toMatchObject({
      Recipients: "2 addresses", "Minimum pool": "0.5 ETH", "First period starts": "Not set yet", "Review period": "Not set yet",
      Splitter: "12.5% for recipients, the rest for 0x2222…2222", Owner: "Not set yet",
    });
    expect(facts({ hasSplitter: true }).Splitter).toBe("Not set yet");
  });

  test.each([
    ["", "Not set yet"], ["  ", "Not set yet"], ["abc", "Not set yet"], ["-1", "Not set yet"], ["1.1234567", "Not set yet"],
    ["123456789012345678901234567890.123456789", "Not set yet"], [" 12.50 ", "12.5 USDG"], ["5000", "5,000 USDG"], ["0", "0 USDG"],
  ])("shows a minimum of %j in USDG as %s", (typed, text) => {
    const policy = { ...NO_POLICY, minPool: typed, minAmount: typed };
    expect(facts({ asset: USDG.address, policy })).toMatchObject({ "Minimum pool": text, "Minimum payout": text });
  });

  test("doesn't wait for the check of a token", () => {
    expect(facts({ policy: { ...NO_POLICY, mode: "holders-twab" } }, { check: null }).Recipients).toBe("Token holders");
  });
});
