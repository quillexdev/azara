import { describe, expect, test } from "vitest";
import { forecastOf, laterText, nextPeriod, runByAzara, servedBy } from "./next-epoch.ts";

const DAY = 86_400;
const START = 1_800_000_000;
const week = { periodStart: START, periodEnd: START + 7 * DAY, periodsCovered: 1, pool: "5", minPool: "0", belowMinimum: false, rolledOver: null };
const at = (days: number) => START + days * DAY;

describe("the next epoch", () => {
  test("waits for its first period, and then for the end of it", () => {
    expect(nextPeriod(week, at(-1))).toEqual({ phase: "ahead", clock: START, periods: 1 });
    expect(nextPeriod(week, at(0))).toEqual({ phase: "running", clock: at(7), periods: 1 });
    expect(nextPeriod(week, at(7) - 1)).toEqual({ phase: "running", clock: at(7), periods: 1 });
  });

  test("is on its way once the period is over, and late after an hour", () => {
    expect(nextPeriod(week, at(7))).toEqual({ phase: "preparing", since: at(7), periods: 1, isLate: false });
    expect(nextPeriod(week, at(7) + 3_601)).toMatchObject({ phase: "preparing", isLate: true });
  });

  test("covers every period that is over", () => {
    const three = { ...week, periodEnd: at(21), periodsCovered: 3 };
    expect(nextPeriod(three, at(21) + 60)).toMatchObject({ phase: "preparing", since: at(21), periods: 3 });
  });

  test.each([
    ["too little", { pool: "5", minPool: "9", belowMinimum: true }],
    ["nothing", { pool: "0", minPool: "0", belowMinimum: false }],
  ])("joins the running period when there is %s to pay", (_, money) => {
    expect(nextPeriod({ ...week, ...money }, at(3))).toEqual({ phase: "running", clock: at(7), periods: 1 });
    expect(nextPeriod({ ...week, ...money }, at(7))).toEqual({ phase: "rolling", clock: at(14), periods: 2 });
    // Two are over and safe, and a third one ended a minute ago.
    const two = { ...week, ...money, periodEnd: at(14), periodsCovered: 2 };
    expect(nextPeriod(two, at(21) + 60)).toEqual({ phase: "rolling", clock: at(28), periods: 4 });
  });

  test.each(["NO_RECIPIENTS", "TOO_LITTLE"] as const)("isn't on its way anymore once its period has joined the next one: %s", (rolledOver) => {
    const joined = { ...week, rolledOver };
    expect(nextPeriod(joined, at(7) + 60)).toEqual({ phase: "rolling", clock: at(14), periods: 2 });
    expect(nextPeriod(joined, at(14) - 1)).toEqual({ phase: "rolling", clock: at(14), periods: 2 });
    // Now both are over. The API says so a while later, when their last block is safe.
    expect(nextPeriod(joined, at(14))).toEqual({ phase: "preparing", since: at(14), periods: 2, isLate: false });
    expect(nextPeriod(joined, at(14) + 3_601)).toMatchObject({ since: at(14), isLate: true });
    const both = { ...week, periodEnd: at(14), periodsCovered: 2 };
    expect(nextPeriod(both, at(14) + 1_800)).toEqual({ phase: "preparing", since: at(14), periods: 2, isLate: false });
    expect(nextPeriod({ ...both, rolledOver }, at(14) + 1_860)).toEqual({ phase: "rolling", clock: at(21), periods: 3 });
  });

  test("comes from Azara, unless something stands in the way", () => {
    const [ours, theirs] = [{ publisher: true, attester: false }, { publisher: false, attester: true }];
    const operators = { publisher: `0x${"aa".repeat(20)}`, attester: `0x${"bb".repeat(20)}`, azara: false, retired: false } as const;
    const distributor = { operators, maxPool: "9", hold: null, nextEpoch: week };
    expect(forecastOf(distributor, ours)).toBe(week);
    expect(forecastOf(distributor, theirs)).toBeNull();
    expect(forecastOf({ ...distributor, operators: { ...operators, retired: true } }, ours)).toBeNull();
    expect(forecastOf({ ...distributor, maxPool: "0" }, ours)).toBeNull();
    expect(forecastOf({ ...distributor, hold: { code: "CANCELLED_BY_ISSUER", periodStart: START, epochId: 3 } }, ours)).toBeNull();
    expect(forecastOf({ ...distributor, nextEpoch: null }, ours)).toBeNull();
  });
});

describe("the operators", () => {
  const AZARA = { publisher: `0x${"aa".repeat(20)}`, attester: `0x${"bb".repeat(20)}` } as const;
  const OTHER = `0x${"cc".repeat(20)}` as const;

  test.each([
    [{ ...AZARA, azara: true, retired: false }, { publisher: true, attester: true }],
    [{ publisher: OTHER, attester: OTHER, azara: false, retired: false }, { publisher: false, attester: false }],
    [{ ...AZARA, publisher: OTHER, azara: false, retired: false }, { publisher: false, attester: true }],
    [{ ...AZARA, attester: OTHER, azara: false, retired: false }, { publisher: true, attester: false }],
    // An address that is only right in the other role is a stranger in this one.
    [{ publisher: AZARA.attester, attester: AZARA.publisher, azara: false, retired: false }, { publisher: false, attester: false }],
  ])("%j are %j", (operators, served) => {
    expect(servedBy({ operators }, { operators: AZARA })).toEqual(served);
  });

  test("that take over later can be Azara's as well", () => {
    expect(runByAzara(AZARA, { operators: AZARA })).toEqual({ publisher: true, attester: true });
    expect(runByAzara({ ...AZARA, attester: OTHER }, { operators: AZARA })).toEqual({ publisher: true, attester: false });
    expect(runByAzara({ publisher: null, attester: AZARA.attester }, { operators: AZARA })).toEqual({ publisher: false, attester: true });
    expect(runByAzara(AZARA, { operators: null })).toBeNull();
    expect(runByAzara(AZARA, null)).toBeNull();
  });

  test.each([
    [{ publisher: true, attester: true }, "Azara runs both of the new ones."],
    [{ publisher: true, attester: false }, "After that Azara proposes the epochs, but somebody else confirms them."],
    [{ publisher: false, attester: true }, "After that somebody else computes and proposes the epochs. Azara only confirms them."],
    [{ publisher: false, attester: false }, "Azara's services stop serving the distributor after that."],
  ])("%j later: %s", (later, text) => {
    expect(laterText({ publisher: true, attester: true }, later)).toBe(text);
  });

  test("of which none ever was Azara's have nothing to lose", () => {
    const none = { publisher: false, attester: false };
    expect(laterText(none, none)).toBe("Azara runs neither of the new ones.");
  });

  test("are strangers as long as nobody knows Azara's own", () => {
    expect(servedBy({ operators: { ...AZARA, azara: false, retired: false } }, { operators: null })).toEqual({ publisher: false, attester: false });
    expect(servedBy({ operators: { ...AZARA, azara: true, retired: false } }, null)).toEqual({ publisher: true, attester: true });
  });
});
