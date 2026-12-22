import { expect, test } from "vitest";
import { contactOf } from "./contact.ts";

const AT = 1_800_000_000_000;
const NEVER = { dataUpdatedAt: 0, errorUpdatedAt: 0, errorUpdateCount: 0, isError: false, isPaused: false };

test("is loading until the first round is over", () => {
  expect(contactOf(NEVER)).toBe("loading");
});

test("has no contact after a first round without an answer, also while the next one runs", () => {
  expect(contactOf({ ...NEVER, errorUpdatedAt: AT, errorUpdateCount: 1, isError: true })).toBe("none");
  // The library forgets the error when it asks again.
  expect(contactOf({ ...NEVER, errorUpdatedAt: AT, errorUpdateCount: 1 })).toBe("none");
});

test("is fine after an answer, whatever happened before it", () => {
  expect(contactOf({ ...NEVER, dataUpdatedAt: AT })).toBe("ok");
  expect(contactOf({ ...NEVER, dataUpdatedAt: AT, errorUpdatedAt: AT - 15_000, errorUpdateCount: 3 })).toBe("ok");
});

test("is only late after one silence, and lost after two minutes of it", () => {
  const silentFor = (ms: number) => contactOf({ ...NEVER, dataUpdatedAt: AT, errorUpdatedAt: AT + ms, errorUpdateCount: 1, isError: true });
  expect(silentFor(15_000)).toBe("late");
  expect(silentFor(119_999)).toBe("late");
  expect(silentFor(120_000)).toBe("lost");
});

test("doesn't blame the server when this device has no network", () => {
  expect(contactOf({ ...NEVER, isPaused: true })).toBe("offline");
  expect(contactOf({ ...NEVER, dataUpdatedAt: AT, errorUpdatedAt: AT + 300_000, errorUpdateCount: 9, isError: true, isPaused: true })).toBe("offline");
});
