import { withSolidDates } from "@/test/dates.ts";
import { ETH, PRODUCTION, ROSE, ROSE_CHECK, USDG } from "@/test/samples.ts";
import type { ConfigResponse } from "@azara/protocol/api";
import { describe, expect, test } from "vitest";
import {
  firstEpoch, firstEpochText, NO_ENTRIES, readCreation, readPercent, startLimits, STEPS, suggestSchedule, unitsFor,
} from "./create.ts";
import type { CreateContext, CreateEntries } from "./create.ts";
import { NO_POLICY } from "./policy.ts";

const [OWNER, OTHER] = ["0x1111111111111111111111111111111111111111", "0x2222222222222222222222222222222222222222"] as const;
const DAY = 86_400;
/** 23 December 2026, 14:00 UTC */
const NOW = Date.UTC(2026, 11, 23, 14) / 1_000;
const MIDNIGHT = Date.UTC(2026, 11, 24) / 1_000;

const context: CreateContext = { config: PRODUCTION, check: ROSE_CHECK, now: NOW, wallet: OWNER };
const complete: CreateEntries = {
  ...NO_ENTRIES, asset: ETH.address, policy: { ...NO_POLICY, mode: "fixed-split", shares: `${OTHER}, 1` }, knowsNoWayBack: true, knowsTheLaw: true,
};
const read = (changes: Partial<CreateEntries>, other: Partial<CreateContext> = {}) => readCreation({ ...complete, ...changes }, { ...context, ...other });
const problemsOf = (...given: Parameters<typeof read>) => read(...given).problems;

describe("the entries", () => {
  test("become what the contract gets, with the suggestions of docs/03", () => {
    const { value, problems } = read({});
    expect(problems).toEqual({});
    expect(value).toMatchObject({
      owner: OWNER, asset: ETH.address, startAt: MIDNIGHT, reviewPeriod: DAY, claimWindow: 90 * DAY, splitter: null,
      policy: { mode: "fixed-split", periodSeconds: "604800" },
    });
  });

  test("without an asset name only that, because amounts need one", () => {
    expect(readCreation(NO_ENTRIES, context)).toEqual({ value: null, problems: { asset: "Choose the asset that recipients will get." } });
    expect(problemsOf({ asset: ROSE })).toHaveProperty("asset");
  });

  test("with a splitter carry its share in hundredths of a percent", () => {
    const splitter = { hasSplitter: true, sharePercent: "12.5", beneficiary: OTHER };
    expect(read(splitter).value?.splitter).toEqual({ beneficiary: OTHER, shareBps: 1_250 });
    // What is typed doesn't count once the splitter is switched off.
    expect(read({ ...splitter, hasSplitter: false, beneficiary: "x" }).value?.splitter).toBeNull();
    expect(problemsOf({ hasSplitter: true })).toEqual({
      sharePercent: "Enter a percentage from 0.01 to 99.99.", beneficiary: "Enter an address.",
    });
  });

  test("belong to the wallet unless somebody names another owner", () => {
    expect(read({ owner: OTHER }).value?.owner).toBe(OTHER);
    expect(problemsOf({}, { wallet: null }).owner).toBe("Enter an address.");
    expect(problemsOf({ owner: "" }).owner).toBe("Enter an address.");
    expect(problemsOf({ owner: ETH.address }).owner).toBe("This is the zero address. Nobody can use it.");
  });

  test("need both confirmations", () => {
    expect(problemsOf({ knowsNoWayBack: false, knowsTheLaw: false })).toEqual({
      knowsNoWayBack: "Confirm this to go on.", knowsTheLaw: "Confirm this to go on.",
    });
  });

  test("have every field in exactly one step", () => {
    const fields = STEPS.flatMap((step) => step.fields);
    expect(new Set(fields).size).toBe(fields.length);
    const everything = problemsOf({
      policy: { ...NO_POLICY, periodSeconds: 5, minPool: "x", minAmount: "x" }, start: "", review: { count: "", unit: 1 }, claim: { count: "", unit: 1 },
      hasSplitter: true, owner: "", knowsNoWayBack: false, knowsTheLaw: false,
    });
    expect(Object.keys(everything).filter((field) => !fields.some((known) => known === field))).toEqual([]);
  });
});

describe("times", () => {
  test("the start is taken as UTC and can be 31 days away, in both directions", () => {
    expect(read({ start: "2026-12-23T14:30" }).value?.startAt).toBe(NOW + 1_800);
    expect(read({ start: "2027-01-23T14:00" }).value?.startAt).toBe(NOW + 31 * DAY);
    // The contract measures it when the transaction arrives, so ten minutes are left for that.
    expect(read({ start: "2026-11-22T14:10" }).value?.startAt).toBe(NOW - 31 * DAY + 600);
    expect(startLimits(NOW, PRODUCTION)).toEqual({ min: "2026-11-22T14:10", max: "2027-01-23T14:00" });
    for (const start of ["2027-01-23T14:01", "2026-11-22T14:09"]) {
      expect(problemsOf({ start })).toEqual({ start: "The start can be at most 31 days away from now, before or after." });
    }
    for (const start of ["", "tomorrow", "2026-12"]) expect(problemsOf({ start })).toEqual({ start: "Enter a date and a time." });
  });

  test("a daily period gets half a day of review", () => {
    expect(suggestSchedule(DAY, PRODUCTION, NOW).review).toEqual({ count: "12", unit: 3_600 });
    expect(suggestSchedule(7 * DAY, PRODUCTION, NOW).review).toEqual({ count: "1", unit: DAY });
  });

  test("the review has to end before the next period does", () => {
    const daily = { ...complete.policy, periodSeconds: DAY };
    expect(problemsOf({ policy: daily, review: { count: "24", unit: 3_600 } })).toEqual({
      review: "The review period has to be shorter than the period, which is 1 day.",
    });
    expect(problemsOf({ policy: daily, review: { count: "23", unit: 3_600 } })).toEqual({});
  });

  test("limits come from the network, and the message names them", () => {
    expect(problemsOf({ review: { count: "11", unit: 3_600 } }).review).toBe("The review period can be 12 hours to 7 days.");
    expect(problemsOf({ claim: { count: "29", unit: DAY } }).claim).toBe("The claim window can be 30 days to 365 days.");
    expect(problemsOf({ claim: { count: "366", unit: DAY } }).claim).toBe("The claim window can be 30 days to 365 days.");
    for (const count of ["", "1.5", "0", "-3", "1e3", "9999999999"]) {
      expect(problemsOf({ claim: { count, unit: DAY } })).toEqual({ claim: "Enter a whole number." });
    }
  });

  test.each([
    ["rehearsal", [60, 600], { minReviewPeriod: 15, minClaimWindow: 60 }, { count: "15", unit: 1 }, { count: "10", unit: 60 }],
    ["staging", [600, 604_800], { minReviewPeriod: 120, minClaimWindow: 600 }, { count: "5", unit: 60 }, { count: "1", unit: DAY }],
  ] as const)("%s suggests times that it accepts, for its shortest period too", (env, periods, limits, review, claim) => {
    const config: ConfigResponse = { ...PRODUCTION, env, periods: [...periods], limits: { ...PRODUCTION.limits, ...limits } };
    for (const periodSeconds of periods) {
      expect(suggestSchedule(periodSeconds, config, NOW)).toMatchObject({ review, claim });
      expect(problemsOf({ policy: { ...complete.policy, periodSeconds } }, { config })).toEqual({});
    }
  });

  test("only units that can hold the limit are offered", () => {
    expect(unitsFor(43_200).map(({ name }) => name)).toEqual(["hours", "days"]);
    expect(unitsFor(30 * DAY).map(({ name }) => name)).toEqual(["days"]);
    expect(unitsFor(15).map(({ name }) => name)).toEqual(["seconds", "minutes", "hours", "days"]);
  });
});

describe("the first epoch", () => {
  const schedule = { startAt: MIDNIGHT, periodSeconds: 7 * DAY, reviewPeriod: DAY };

  test("closes one period after the start and opens after the review", () => {
    expect(firstEpochText(schedule, NOW)).toBe(
      withSolidDates("First epoch closes 31 Dec 2026, 00:00 UTC, then opens for claims around 1 Jan 2027, 00:00 UTC."),
    );
  });

  test("covers every whole period that has passed, and can't open in the past", () => {
    const startAt = NOW - 20 * DAY;
    expect(firstEpoch({ ...schedule, startAt }, NOW)).toEqual({ closes: startAt + 14 * DAY, opens: NOW + DAY });
    expect(firstEpoch({ ...schedule, startAt: NOW - DAY }, NOW)).toEqual({ closes: NOW + 6 * DAY, opens: NOW + 7 * DAY });
  });
});

test.each([["0.01", 1], ["12.5", 1_250], [" 50 % ", 5_000], ["99.99", 9_999], ["100", null], ["0", null], ["0.001", null], ["", null], ["half", null]])(
  "a share of %j",
  (text, bps) => {
    expect(readPercent(text)).toBe(bps);
  },
);

test("another asset brings suggestions in its own units", () => {
  expect(read({ asset: USDG.address }).value?.policy).toMatchObject({ asset: USDG.address, minPool: "25000000" });
});
