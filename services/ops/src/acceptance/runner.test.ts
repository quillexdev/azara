import { createLogger } from "@azara/shared";
import { expect, it, vi } from "vitest";
import { runScenarios, Skipped, TEST_NETWORKS } from "./runner.ts";
import type { Finding, Scenario } from "./runner.ts";

const log = createLogger("ops", "test", "0000000");
log.level = "silent";
const { signal } = new AbortController();
const stage = { world: null, appEnv: "staging", log, signal, only: [] } as const;

const scenario = (id: string, run: Scenario<null>["run"], change: Partial<Scenario<null>> = {}): Scenario<null> => ({
  id, title: `about ${id}`, environments: TEST_NETWORKS, run, ...change,
});
const play = async (scenarios: Scenario<null>[], change = {}) => {
  const { passed, summary } = await runScenarios(scenarios, { ...stage, ...change });
  return { passed, findings: summary.scenarios as Finding[] };
};
const fine = () => Promise.resolve();

it("keeps what every scenario did and saw", async () => {
  const written = vi.spyOn(log, "info");
  const { passed, findings } = await play([
    scenario("C1", (_, notes) => {
      notes.transaction("0x01");
      notes.evidence({ amount: 2n ** 80n });
      notes.evidence({ epochId: 7n });
      return Promise.resolve();
    }),
  ]);
  expect(passed).toBe(true);
  expect(findings).toEqual([{
    id: "C1", title: "about C1", result: "passed", reason: null, seconds: expect.any(Number) as number,
    transactions: ["0x01"], evidence: { amount: "1208925819614629174706176", epochId: "7" },
  }]);
  expect(written.mock.calls).toEqual([[findings[0], "C1 passed"]]);
});

it("goes on after a failure, and fails in the end", async () => {
  const { passed, findings } = await play([
    scenario("C1", () => Promise.reject(new Error("no answer from https://rpc.example/v2/key"))),
    scenario("C2", fine),
  ]);
  expect(passed).toBe(false);
  expect(findings).toMatchObject([{ result: "failed", reason: "no answer from https://rpc.example/…" }, { result: "passed" }]);
});

it("accepts a skipped scenario only with a reason", async () => {
  const here = scenario("C1", fine);
  const elsewhere = scenario("C2", fine, { environments: ["rehearsal"] });
  const both = await play([here, elsewhere]);
  expect(both.passed).toBe(true);
  expect(both.findings[1]).toMatchObject({ result: "skipped", reason: "this only means something in rehearsal" });

  const empty = scenario("C3", () => Promise.reject(new Skipped("production has no epoch yet")));
  expect(await play([here, empty])).toMatchObject({ passed: true, findings: [{}, { result: "skipped", reason: "production has no epoch yet" }] });
  expect(await play([here, scenario("C4", () => Promise.reject(new Skipped()))])).toMatchObject({ passed: false });
  // A suite in which nothing ran has shown nothing.
  expect((await play([elsewhere])).passed).toBe(false);
});

it("runs most scenarios at the same time, and the others on their own", async () => {
  const running = new Set<string>();
  const seen: Record<string, string[]> = {};
  const slow = (id: string) => scenario(id, async () => {
    running.add(id);
    await new Promise((resolve) => setTimeout(resolve, 20));
    seen[id] = [...running].sort();
    running.delete(id);
  });
  const { findings } = await play([{ ...slow("F1"), isAlone: true }, slow("F2"), { ...slow("F3"), isAlone: true }, slow("F4")]);
  expect(seen).toEqual({ F1: ["F1"], F2: ["F2", "F4"], F3: ["F3"], F4: ["F4"] });
  expect(findings.map(({ id }) => id)).toEqual(["F2", "F4", "F1", "F3"]);
});

it("plays single scenarios when their IDs are given", async () => {
  const scenarios = [scenario("C1", fine), scenario("C2", fine), { ...scenario("C3", fine), isAlone: true }];
  const { findings } = await play(scenarios, { only: ["C3", "C1"] });
  expect(findings.map(({ id }) => id)).toEqual(["C1", "C3"]);
  await expect(play(scenarios, { only: ["C1", "C9"] })).rejects.toThrow("no scenario C9, only C1, C2, C3");
});

it("starts nothing any more after it was told to stop", async () => {
  const run = vi.fn(fine);
  expect(await play([scenario("C1", run)], { signal: AbortSignal.abort(new Error("received SIGTERM")) })).toMatchObject({
    passed: false, findings: [{ result: "failed", reason: "received SIGTERM" }],
  });
  expect(run).not.toHaveBeenCalled();
});
