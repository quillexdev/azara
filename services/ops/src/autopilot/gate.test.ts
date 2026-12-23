// What production believes about the test network, and what the test network believes about the
// file that the build run leaves behind.
import { readFileSync } from "node:fs";
import type { Settings } from "@azara/db";
import { describe, expect, it } from "vitest";
import { COMMIT } from "../testing/setup.ts";
import { parseEvidence } from "./evidence.ts";
import { GATE_ITEMS, summarize, whyClosed } from "./gate.ts";

const now = () => Math.floor(Date.now() / 1_000);
const items = GATE_ITEMS.map((item) => ({ ...item, passed: true, detail: "" }));

const evidence = "https://github.com/quillexdev/azara/blob/run-1-rc1/reports/run-1/rehearsal.md";
const run = { finishedAt: "2026-01-02T03:04:05Z", passed: true, evidence };
const file = {
  tag: "run-1-rc1", commit: COMMIT,
  rehearsal: { runs: [run, run, run] },
  contracts: {
    slither: { high: 0, medium: 0 }, coverage: { lines: 100, statements: 100, branches: 98.5, functions: 100 }, mutations: { planted: 20, caught: 20 }, evidence,
  },
  review: { round: 4, newFindings: 0, evidence },
  restore: { passed: true, evidence },
};

describe("mainnet", () => {
  type Peer = Settings["peer"];
  const closed = (change: Partial<Omit<Peer, "gate">> & { gate?: Partial<Peer["gate"]> } = {}) => {
    const { gate, ...rest } = change;
    const peer = {
      env: "staging", commit: COMMIT, funding: null, siteOpen: false, steps: [], receivedAt: now(), ...rest,
      gate: { passed: true, checkedAt: now(), items, ...gate },
    } satisfies Peer;
    return whyClosed(peer, COMMIT);
  };

  it("opens when the test network has passed everything with this very version", () => {
    expect(closed()).toBeNull();
    // One more item than this version knows changes nothing.
    expect(closed({ gate: { items: [...items, { id: "extra", label: "", passed: true, detail: "" }] } })).toBeNull();
  });

  it("stays closed while nobody knows how the test network is doing", () => {
    expect(whyClosed(null, COMMIT)).toBe("The test network has not answered yet.");
    expect(closed({ env: "production" })).toBe("The test network has not answered yet.");
    expect(closed({ env: "rehearsal" })).toBe("The test network has not answered yet.");
    expect(closed({ receivedAt: now() - 601 })).toBe("The test network has not answered for a while.");
    expect(closed({ gate: { checkedAt: now() - 3_601 } })).toBe("The test network has not checked itself for a while.");
  });

  it("does not count what another version has passed", () => {
    expect(closed({ commit: "fedcba9876543210fedcba9876543210fedcba98" })).toBe("The test network runs another version.");
    expect(closed({ commit: COMMIT.slice(0, 7) })).toBe("The test network runs another version.");
  });

  it("looks at every item, whatever the sum of them says", () => {
    const waiting = "Waiting for the test network to pass every check.";
    expect(closed({ gate: { passed: false } })).toBe(waiting);
    expect(closed({ gate: { checkedAt: null } })).toBe(waiting);
    expect(closed({ gate: { items: [] } })).toBe(waiting);
    for (const { id } of GATE_ITEMS) {
      expect(closed({ gate: { items: items.filter((item) => item.id !== id) } }), id).toBe(waiting);
      expect(closed({ gate: { items: items.map((item) => ({ ...item, passed: item.id !== id })) } }), id).toBe(waiting);
    }
  });
});

describe("the evidence from the build run", () => {
  it("is taken as it is", () => {
    expect(parseEvidence(JSON.parse(JSON.stringify(file)), COMMIT)).toEqual(file);
  });

  it("has the format that the README describes", () => {
    const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
    const [, example = ""] = /```json\n([\s\S]*?)```/.exec(readme) ?? [];
    const { commit, ...rest } = JSON.parse(example) as { commit: string };
    expect(parseEvidence({ commit, ...rest }, commit).commit).toBe(commit);
  });

  it.each([
    ["nothing", null, "the whole file"],
    ["a web page", "<!DOCTYPE html>", "the whole file"],
    ["an unknown field", { ...file, isFine: true }, "isFine"],
    ["a missing field", { ...file, review: undefined }, "review"],
    ["a short commit", { ...file, commit: COMMIT.slice(0, 7) }, "commit: must be the full hash of the release commit"],
    ["a branch for a tag", { ...file, tag: "main" }, "tag: must be a release tag such as run-1-rc1"],
    ["no run at all", { ...file, rehearsal: { runs: [] } }, "rehearsal.runs"],
    ["a run without a time", { ...file, rehearsal: { runs: [{ ...run, finishedAt: "yesterday" }] } }, "rehearsal.runs.0.finishedAt"],
    ["a text for a yes", { ...file, restore: { passed: "yes", evidence } }, "restore.passed"],
    ["more than everything", { ...file, contracts: { ...file.contracts, coverage: { ...file.contracts.coverage, lines: 101 } } }, "contracts.coverage.lines"],
    ["less than nothing", { ...file, contracts: { ...file.contracts, slither: { high: -1, medium: 0 } } }, "contracts.slither.high"],
    ["evidence that lies elsewhere", { ...file, restore: { passed: true, evidence: "https://github.com/quillexdev/azara-fork/x" } }, "restore.evidence: must be a page of the repository"],
  ])("is refused with %s", (_, wrong, message) => {
    expect(() => parseEvidence(wrong, COMMIT)).toThrow(message);
  });

  it("is refused when it is about another version", () => {
    expect(() => parseEvidence({ ...file, commit: "fedcba9876543210fedcba9876543210fedcba98" }, COMMIT)).toThrow("is about fedcba9, not about this version");
  });
});

it("says how many checks are left", () => {
  const gate = (missing: number) => ({ commit: COMMIT, passed: missing === 0, checkedAt: now(), items: items.map((item, i) => ({ ...item, passed: i >= missing })) });
  expect(summarize(gate(0))).toBe("All 9 checks passed.");
  expect(summarize(gate(2))).toBe("2 of 9 checks didn't pass.");
});
