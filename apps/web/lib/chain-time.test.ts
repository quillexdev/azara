import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type * as ChainTime from "./chain-time.ts";

const NOON = 1_767_268_800;
const HOUR = 3_600;

let time: typeof ChainTime;

/** Sets the clock of the device, or of the server. */
const setClock = (seconds: number) => {
  vi.setSystemTime(seconds * 1_000);
};

beforeEach(async () => {
  vi.useFakeTimers();
  setClock(NOON);
  vi.resetModules(); // each test is a visit of its own
  time = await import("./chain-time.ts");
});

afterEach(() => {
  vi.useRealTimers();
});

test("the server never names a time before the newest block, nor one that has passed", () => {
  expect(time.chainTime(NOON + 40)).toBe(NOON + 40);
  expect(time.chainTime(NOON - HOUR)).toBe(NOON);
});

test("the clock of the device counts until a page has named a time", () => {
  expect(time.readChainTime()).toBe(NOON);
});

test.each([["slow", -3 * HOUR], ["fast", 3 * HOUR]])("a clock that is hours %s is put right", (_, error) => {
  setClock(NOON + error);
  time.setChainTime(NOON);
  expect(time.readChainTime()).toBe(NOON);
  vi.advanceTimersByTime(90_000);
  expect(time.readChainTime()).toBe(NOON + 90);
});

test("a page from the history of the browser doesn't turn the time back", () => {
  time.setChainTime(NOON);
  vi.advanceTimersByTime(600_000);
  time.setChainTime(NOON); // the same page once more, ten minutes later
  expect(time.readChainTime()).toBe(NOON + 600);
});

test("an answer that was on its way for a shorter time makes the clock more exact", () => {
  time.setChainTime(NOON - 9);
  expect(time.readChainTime()).toBe(NOON - 9);
  time.setChainTime(NOON - 1);
  expect(time.readChainTime()).toBe(NOON - 1);
});
