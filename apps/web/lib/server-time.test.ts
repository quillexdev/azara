import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type * as ServerTime from "./server-time.ts";

const NOON = 1_767_268_800;
const MINUTE = 60;

let time: typeof ServerTime;

/** Sets the clock of the device, or of the server. */
const setClock = (seconds: number) => {
  vi.setSystemTime(seconds * 1_000);
};

beforeEach(async () => {
  vi.useFakeTimers();
  setClock(NOON);
  vi.resetModules(); // each test is a visit of its own
  time = await import("./server-time.ts");
});

afterEach(() => {
  vi.useRealTimers();
});

test("the server names its own time, and the clock of the device counts until then", () => {
  expect(time.serverTime()).toBe(NOON);
  expect(time.readServerTime()).toBe(NOON);
});

test.each([["slow", -10 * MINUTE], ["fast", 10 * MINUTE]])("a clock that is ten minutes %s is put right", (_, error) => {
  setClock(NOON + error);
  time.setServerTime(NOON);
  expect(time.readServerTime()).toBe(NOON);
  vi.advanceTimersByTime(90_000);
  expect(time.readServerTime()).toBe(NOON + 90);
});

test("a page from the history of the browser doesn't turn the time back", () => {
  time.setServerTime(NOON);
  vi.advanceTimersByTime(600_000);
  time.setServerTime(NOON); // the same page once more, ten minutes later
  expect(time.readServerTime()).toBe(NOON + 600);
});

test("the next page also knows the time after somebody has changed the clock of the device", () => {
  setClock(NOON - 10 * MINUTE);
  time.setServerTime(NOON);
  setClock(NOON + MINUTE);
  time.setServerTime(NOON + MINUTE);
  expect(time.readServerTime()).toBe(NOON + MINUTE);
});
