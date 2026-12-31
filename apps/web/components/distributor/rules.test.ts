import type { Policy } from "@azara/protocol";
import { describe, expect, test } from "vitest";
import { currentRules } from "./rules.ts";

const START = 1_800_000_000;
const DAY = 86_400;
const HASH = `0x${"9".repeat(64)}` as const;

const rulesOf = (minPool: string, count: number) => ({
  policy: {
    version: "azara-policy-1", chainId: "4663", asset: `0x${"0".repeat(40)}`, periodSeconds: String(DAY), minPool, minAmount: "0",
    mode: "fixed-split", shares: [],
  } satisfies Policy,
  recipients: { kind: "fixed", count } as const,
});
const [OLD, NEW] = [rulesOf("0", 2), rulesOf("5", 3)];
const UNKNOWN = { policy: null, recipients: { kind: "unknown" } } as const;

const pending = (effectiveAt: number, rules: typeof NEW | typeof UNKNOWN = NEW) => ({ policyHash: HASH, effectiveAt, ...rules });
const nextEpoch = { periodStart: START, periodEnd: START + DAY, periodsCovered: 1, pool: "7", minPool: "0", belowMinimum: false, rolledOver: null };
const known = { ...OLD, pendingPolicy: null, nextEpoch, hold: null };

describe("the rules of the running period", () => {
  test("are the ones of the contract while nothing is scheduled", () => {
    expect(currentRules(known, START + 9)).toEqual({ ...OLD, since: null });
  });

  test.each([
    { effectiveAt: START - 1, now: START, since: START },
    { effectiveAt: START, now: START + 9, since: START },
    // The period had already begun, so it keeps the old ones, also after that moment.
    { effectiveAt: START + 1, now: START + 9, since: null },
    // The first period of all is still ahead.
    { effectiveAt: START - 1, now: START - 1, since: null },
  ])("change with the first period that starts late enough: $effectiveAt at $now", ({ effectiveAt, now, since }) => {
    expect(currentRules({ ...known, pendingPolicy: pending(effectiveAt) }, now)).toEqual({ ...(since === null ? OLD : NEW), since });
  });

  test("can be unknown, and then only the period on hold tells its start", () => {
    const hold = { code: "POLICY_UNKNOWN", periodStart: START, epochId: null } as const;
    const change = { ...known, pendingPolicy: pending(START, UNKNOWN), nextEpoch: null };
    expect(currentRules({ ...change, hold }, START + DAY)).toEqual({ ...UNKNOWN, since: START });
    expect(currentRules(change, START + DAY)).toEqual({ ...OLD, since: null });
  });
});
