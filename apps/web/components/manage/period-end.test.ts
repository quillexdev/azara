import { PRODUCTION } from "@/test/samples.ts";
import type { DistributorResponse } from "@azara/protocol/api";
import { expect, test } from "vitest";
import { periodEndText } from "./period-end.ts";

const DAY = 86_400;
const START = Date.UTC(2026, 11, 28) / 1_000;
const at = (days: number) => START + days * DAY;
const OWN = { publisher: `0x${"aa".repeat(20)}`, attester: `0x${"bb".repeat(20)}` } as const;
const config = { ...PRODUCTION, operators: OWN };

type Facts = Parameters<typeof periodEndText>[0];
type Next = NonNullable<DistributorResponse["nextEpoch"]>;
const next: Next = { periodStart: START, periodEnd: at(7), periodsCovered: 1, pool: "5", minPool: "0", belowMinimum: false, rolledOver: null };
const facts: Facts = { startAt: START, nextEpoch: next, hold: null, maxPool: "9", operators: { ...OWN, azara: true, retired: false } };
const text = (changes: Partial<Facts>, now: number) => periodEndText({ ...facts, ...changes }, config, now);

test.each([
  ["before it begins", at(-3)],
  ["while it runs", at(6)],
])("the first period ends on its own day, also %s", (_, now) => {
  expect(text({}, now)).toBe("The first period ends on 4\u00a0Jan\u00a02027, 00:00 UTC.");
});

test("a later period is the running one", () => {
  const second = { ...next, periodStart: at(7), periodEnd: at(14) };
  expect(text({ nextEpoch: second }, at(8))).toBe("The running period ends on 11\u00a0Jan\u00a02027, 00:00 UTC.");
  // Nothing came in during the first one, or it began long before the distributor was made.
  expect(text({ nextEpoch: { ...next, pool: "0" } }, at(8))).toBe("The running period ends on 11\u00a0Jan\u00a02027, 00:00 UTC.");
});

test.each<[string, Partial<Facts>, number]>([
  ["the epoch of the last one is on its way", {}, at(8)],
  ["an epoch is on hold", { hold: { code: "POLICY_UNKNOWN", periodStart: START, epochId: null } }, at(3)],
  ["nobody knows the rules", { nextEpoch: null }, at(3)],
  ["Azara has replaced the operators", { operators: { ...OWN, azara: false, retired: true } }, at(3)],
  ["somebody else proposes", { operators: { publisher: OWN.attester, attester: OWN.attester, azara: false, retired: false } }, at(3)],
  ["Azara doesn't pay out this asset", { maxPool: "0" }, at(3)],
])("no day is named when %s", (_, changes, now) => {
  expect(text(changes, now)).toBeNull();
});
