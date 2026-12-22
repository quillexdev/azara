import { expect, it } from "vitest";
import { coveredSeconds } from "./soak.ts";

const HOUR = 3_600_000;
const START = 1_767_225_600_000;
const covered = (...hours: number[]) => coveredSeconds(START, hours.map((hour) => START + hour * HOUR), 2 * HOUR) / 3_600;

it("counts the time between comparisons that are close to each other", () => {
  expect(covered()).toBe(0);
  expect(covered(1, 2, 3)).toBe(3);
  expect(covered(1, 3)).toBe(3);
});

it("does not count the time while nobody was watching", () => {
  expect(covered(1, 2, 30, 31)).toBe(3);
  expect(covered(5)).toBe(0);
  expect(covered(5, 6)).toBe(1);
});
