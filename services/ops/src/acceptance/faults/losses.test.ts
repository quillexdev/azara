import { expect, it } from "vitest";
import { compareFacts } from "./losses.ts";

const none = { factories: [], distributors: [], splitters: [], epochs: [], claims: [], fundings: [], chain_events: [], ledgers: [], payouts: [] };
const before = { ...none, claims: ["a", "b"], epochs: ["one"] };

it("finds no difference in the same rows, in any order", () => {
  expect(compareFacts({ ...before, claims: ["b", "a"] }, before)).toBeNull();
});

it("says which rows are missing and which ones are new", () => {
  expect(compareFacts({ ...before, claims: ["a"] }, before)).toBe("of 2 rows in claims, 1 are missing, and 0 are new. For example b and ");
  expect(compareFacts({ ...before, epochs: ["another"] }, before)).toBe("of 1 rows in epochs, 1 are missing, and 1 are new. For example one and another");
});
