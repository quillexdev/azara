import "@/test/settings.ts";
import { describe, expect, test } from "vitest";
import type { Comparison } from "@/lib/recompute/compare.ts";
import type { Computation, Outcome, Report, Step } from "@/lib/recompute/run.ts";
import { drawnOf, marksOf } from "./marks.ts";
import type { RecomputeState } from "./marks.ts";

const report = (step: Step): Report => ({
  step, part: null, bytes: null, payouts: null, drawn: { leaves: step === "tree" ? 1 : 0, tree: step === "tree" ? 1 : 0, isMatch: null },
});
const done = (outcome: Outcome, step: Step, isFile = false): RecomputeState => ({ phase: "done", isFile, report: report(step), outcome });

const same: Comparison[] = ["hash", "root", "total"].map((value) => ({ value: value as Comparison["value"], onChain: "1", computed: "1" }));
const differing = (...values: string[]) => same.map((item) => (values.includes(item.value) ? { ...item, computed: "2" } : item));

/** Only what the marks look at. */
function computed(comparisons: Comparison[] | null, refused: Computation["refused"] = null): Outcome {
  const isMatch = comparisons === null ? null : refused === null && comparisons.every((item) => item.onChain === item.computed);
  return { kind: "computed", comparisons, refused, isMatch } as unknown as Outcome;
}

describe("the steps", () => {
  test("wait, then turn active one after the other", () => {
    expect(marksOf({ phase: "idle" })).toEqual(["upcoming", "upcoming", "upcoming", "upcoming", "upcoming"]);
    expect(marksOf({ phase: "running", isFile: false, report: null })[0]).toBe("active");
    expect(marksOf({ phase: "running", isFile: false, report: report("hash") })).toEqual(["done", "done", "active", "upcoming", "upcoming"]);
  });

  test("of a file begin with the file", () => {
    expect(marksOf({ phase: "running", isFile: true, report: report("chain") })).toEqual(["done", "active", "upcoming", "upcoming", "upcoming"]);
  });

  test("are all done after a match", () => {
    expect(marksOf(done(computed(same), "tree"))).toEqual(["done", "done", "done", "done", "done"]);
  });

  test("don't claim that a hash matched when the chain has none for it", () => {
    expect(marksOf(done(computed(null), "tree", true))).toEqual(["done", "done", "upcoming", "done", "done"]);
    expect(marksOf(done(computed(null, "BAD_END"), "compute", true))).toEqual(["done", "done", "upcoming", "wrong", "upcoming"]);
  });

  test("show where a mismatch is", () => {
    expect(marksOf(done(computed(differing("hash", "root")), "tree"))).toEqual(["done", "done", "wrong", "done", "wrong"]);
    expect(marksOf(done(computed(differing("total")), "tree"))).toEqual(["done", "done", "done", "done", "wrong"]);
    expect(marksOf(done(computed(differing("hash"), "BAD_END"), "compute"))).toEqual(["done", "done", "wrong", "wrong", "upcoming"]);
  });

  test("stop where it went wrong", () => {
    const explanation = { text: "The chain is silent." };
    expect(marksOf({ phase: "failed", isFile: false, report: report("ledger"), explanation })).toEqual(["done", "wrong", "upcoming", "upcoming", "upcoming"]);
    const missing: Outcome = { kind: "missing", missing: "no-epoch", epoch: { distributor: `0x${"d1".repeat(20)}`, id: 1 } };
    expect(marksOf(done(missing, "chain"))).toEqual(["wrong", "upcoming", "upcoming", "upcoming", "upcoming"]);
  });
});

describe("the drawing", () => {
  test("shows the epoch itself until somebody recomputes it, and after a failure", () => {
    expect(drawnOf({ phase: "idle" })).toBeNull();
    expect(drawnOf({ phase: "failed", isFile: false, report: report("tree"), explanation: { text: "" } })).toBeNull();
    expect(drawnOf(done({ kind: "not-a-ledger" }, "ledger", true))).toBeNull();
    expect(drawnOf(done(computed(null), "tree", true))).toBeNull();
  });

  test("follows the engine, and ends with the verdict", () => {
    expect(drawnOf({ phase: "running", isFile: false, report: null })).toEqual({ leaves: 0, tree: 0, isMatch: null });
    expect(drawnOf(done(computed(same), "tree"))).toEqual({ leaves: 1, tree: 1, isMatch: true });
    expect(drawnOf(done(computed(differing("hash"), "BAD_END"), "compute"))).toEqual({ leaves: 0, tree: 0, isMatch: false });
  });
});
