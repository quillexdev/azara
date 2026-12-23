import { expect, it } from "vitest";
import { faultOf } from "./reviews.ts";

const checks = (...failed: string[]) => ["A1", "A6", "A8", "A9", "A10"].map((id) => ({ id, passed: !failed.includes(id), detail: "" }));

it.each([
  [["A8"], "money"], [["A6"], "transfers"], [["A8", "A10"], "transfers"], [["A8", "A9"], "other"], [["A1"], "other"],
] as const)("finds out what %j is about", (failed, fault) => {
  expect(faultOf(checks(...failed))).toBe(fault);
});

it("never takes an epoch for a harmless one when nobody wrote down why it was stopped", () => {
  expect([faultOf(null), faultOf([]), faultOf(checks())]).toEqual(["other", "other", "other"]);
});
