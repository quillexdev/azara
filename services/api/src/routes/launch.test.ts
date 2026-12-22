import type { LaunchStep } from "@azara/protocol/api";
import { describe, expect, it } from "vitest";
import { mainnetState, testnetState } from "./launch.ts";

const steps = (states: Record<string, LaunchStep["state"]>): LaunchStep[] =>
  Object.entries(states).map(([id, state]) => ({ id, state, label: "", startedAt: null, finishedAt: null, transactions: [], detail: null }));

describe("the state of the test network", () => {
  it("moves from the funds to the end", () => {
    expect(testnetState([])).toBe("waiting_for_funds");
    expect(testnetState(steps({ T1: "waiting" }))).toBe("waiting_for_funds");
    expect(testnetState(steps({ T1: "done", T2: "pending" }))).toBe("running");
    expect(testnetState(steps({ T1: "done", T6: "running", T7: "pending" }))).toBe("running");
    expect(testnetState(steps({ T1: "done", T7: "running" }))).toBe("soaking");
    expect(testnetState(steps({ T1: "done", T7: "waiting" }))).toBe("soaking");
    expect(testnetState(steps({ T1: "done", T7: "done", T8: "running" }))).toBe("running");
    expect(testnetState(steps({ T1: "done", T7: "done", T8: "done" }))).toBe("done");
  });

  it("says first when somebody has to look at it", () => {
    expect(testnetState(steps({ T1: "done", T3: "needs_agent", T7: "running" }))).toBe("needs_agent");
  });
});

describe("the state of mainnet", () => {
  it("stays locked, whatever its steps say, until the version has passed", () => {
    expect(mainnetState([], false)).toBe("locked");
    expect(mainnetState(steps({ M1: "waiting" }), false)).toBe("locked");
    expect(mainnetState(steps({ M1: "done", M2: "waiting" }), true)).toBe("waiting_for_funds");
    expect(mainnetState(steps({ M2: "done", M3: "running" }), true)).toBe("running");
    expect(mainnetState(steps({ M3: "needs_agent" }), false)).toBe("needs_agent");
  });

  it("is done for good, also when a newer version is on staging", () => {
    expect(mainnetState(steps({ M6: "done" }), false)).toBe("done");
  });
});
