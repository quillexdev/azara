import { expect, it } from "vitest";
import { summarize } from "./all.ts";

const START = new Date("2027-01-01T00:00:00Z");
const scenario = { id: "C1", title: "about C1", result: "passed", reason: null, seconds: 1.5, transactions: ["0x01"], evidence: { much: "more" } };
const row = {
  id: 7n, command: "acceptance chain", commit: "0123456", passed: true, summary: { scenarios: [scenario] },
  startedAt: new Date("2027-01-01T00:10:00Z"), finishedAt: new Date("2027-01-01T00:11:30Z"),
};

it("says of every suite how it went, without its evidence", () => {
  expect(summarize(row, START)).toEqual({ passed: true, seconds: 90, scenarios: [{ id: "C1", result: "passed", reason: null, seconds: 1.5 }] });
  expect(summarize({ ...row, passed: false, summary: { error: "no RPC" } }, START)).toEqual({ passed: false, seconds: 90, summary: { error: "no RPC" } });
});

it("says which scenarios passed only at the second try", () => {
  const evidence = { much: "more", repeatedAfter: "the page didn't answer" };
  const scenarios = [scenario, { ...scenario, id: "W5", evidence }, { ...scenario, id: "W15", evidence: { repeatedAfter: ["/", "/claim"] } }, { ...scenario, id: "C3", evidence: undefined }];
  expect((summarize({ ...row, summary: { scenarios } }, START).scenarios as object[]).map((found) => ("repeatedAfter" in found ? found.repeatedAfter : null))).toEqual([
    null, "the page didn't answer", ["/", "/claim"], null,
  ]);
});

it("counts neither a suite that didn't run nor a run from before", () => {
  expect(summarize(null, START)).toEqual({ passed: false, error: "it has not run" });
  expect(summarize(row, new Date("2027-01-01T00:20:00Z"))).toEqual({ passed: false, error: "it has not run" });
});
