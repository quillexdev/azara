import { describe, expect, it, vi } from "vitest";
import { log } from "../../testing/setup.ts";
import { Skipped } from "../runner.ts";
import type { Notes } from "../runner.ts";
import { twice } from "./index.ts";
import { keep } from "./shared.ts";
import type { Web } from "./shared.ts";

describe("a flow that is repeated once at most", () => {
  const play = async (run: () => Promise<void>, signal = new AbortController().signal) => {
    const evidence: Record<string, unknown> = {};
    const notes: Notes = { transaction: () => undefined, evidence: (found) => void Object.assign(evidence, found) };
    const flow = twice({ id: "W8", title: "Claim", environments: ["rehearsal"], run });
    const failure = await flow.run({ log, signal } as Web, notes).then(() => null, (error: unknown) => (error as Error).message);
    return { failure, evidence };
  };

  it("says nothing about one that works", async () => {
    const run = vi.fn(() => Promise.resolve());
    expect(await play(run)).toEqual({ failure: null, evidence: {} });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("reports why it had to begin again", async () => {
    const run = vi.fn(() => Promise.resolve()).mockRejectedValueOnce(new Error("the page was slow"));
    expect(await play(run)).toEqual({ failure: null, evidence: { repeatedAfter: "the page was slow" } });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("fails with the second reason, and keeps the first", async () => {
    const run = vi.fn(() => Promise.reject(new Error("still broken"))).mockRejectedValueOnce(new Error("broken"));
    expect(await play(run)).toEqual({ failure: "still broken", evidence: { repeatedAfter: "broken" } });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("doesn't repeat what has nothing to show, or what was stopped", async () => {
    const skip = vi.fn(() => Promise.reject(new Skipped("nothing to claim")));
    expect(await play(skip)).toEqual({ failure: "nothing to claim", evidence: {} });
    const stopped = vi.fn(() => Promise.reject(new Error("the program ends")));
    expect(await play(stopped, AbortSignal.abort())).toEqual({ failure: "the program ends", evidence: {} });
    expect([skip, stopped].map(({ mock }) => mock.calls.length)).toEqual([1, 1]);
  });
});

it("makes something once for everybody, and again after a failure", async () => {
  const make = vi.fn(() => Promise.resolve("made")).mockRejectedValueOnce(new Error("no gas"));
  const get = keep(make);
  await expect(Promise.all([get(), get()])).rejects.toThrow("no gas");
  expect(make).toHaveBeenCalledTimes(1);
  expect(await Promise.all([get(), get()])).toEqual(["made", "made"]);
  expect(make).toHaveBeenCalledTimes(2);
});
