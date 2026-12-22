// How the launch remembers where it stands, against a real database.
import { launchSteps } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import type { Hex } from "@azara/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { COMMIT, log, newAddress } from "../testing/setup.ts";
import { createRunner, isStopped, NeedsAgent, openSteps, readStep, setBack } from "./steps.ts";
import type { Step } from "./steps.ts";

const IDS = ["T1", "T2", "T3"] as const;
const release = { commit: COMMIT, factory: newAddress() };
const next = { ...release, commit: "fedcba9876543210fedcba9876543210fedcba98" };
const hash = (digit: string): Hex => `0x${digit.repeat(64)}`;

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase(inject("postgresPort"));
});
afterAll(async () => {
  await database.drop();
});
beforeEach(async () => {
  await database.app.db.delete(launchSteps);
  await openSteps(database.app.db, IDS, release, false);
});

/** One process that works on steps. It stops at the end of its test. */
function start() {
  const stop = new AbortController();
  const alert = vi.fn();
  const work = createRunner({ db: database.app.db, log, alert, signal: stop.signal, retryMs: 10 });
  return { alert, stop: () => { stop.abort(new Error("stopped")); }, work: (step: Omit<Step, "id"> & Partial<Step>) => work({ id: "T1", ...step }) };
}

const step = async (id: (typeof IDS)[number] = "T1") => {
  const row = await readStep(database.app.db, id);
  if (row === null) throw new Error(`there is no step ${id}`);
  return row;
};

const untilStopped = async (id: (typeof IDS)[number] = "T1") => {
  await vi.waitFor(async () => {
    expect((await step(id)).state).toBe("needs_agent");
  });
};

describe("a step", () => {
  it("is done once, and never runs again", async () => {
    const run = vi.fn(() => Promise.resolve("It works."));
    const { work } = start();
    await work({ tries: 1, run });
    await start().work({ tries: 1, run });
    expect(run).toHaveBeenCalledTimes(1);
    const { state, detail, startedAt, finishedAt } = await step();
    expect({ state, detail }).toEqual({ state: "done", detail: { ...release, message: "It works." } });
    expect(finishedAt?.getTime()).toBeGreaterThanOrEqual(startedAt?.getTime() ?? Infinity);
  });

  it("is tried again as often as it may, and then waits for somebody", async () => {
    let isBroken = true;
    const run = vi.fn(() => (isBroken ? Promise.reject(new Error("the RPC at https://user:key@rpc.example/secret is away\nand more")) : Promise.resolve("It works.")));
    const { alert, work } = start();
    const isDone = work({ tries: 3, run });
    await untilStopped();
    expect(run).toHaveBeenCalledTimes(3);
    // Everybody can read this on /launch, so an address keeps its password and its path to itself.
    expect((await step()).detail.message).toBe("the RPC at https://…@rpc.example/… is away");
    expect(await isStopped(database.app.db)).toBe(true);
    await vi.waitFor(() => {
      expect(alert).toHaveBeenCalledWith("LAUNCH_STOPPED", expect.stringContaining("step T1 needs attention"));
    });
    expect(run).toHaveBeenCalledTimes(3);

    isBroken = false;
    expect(await setBack(database.app.db, "T1")).toBe(true);
    await isDone;
    expect(run).toHaveBeenCalledTimes(4);
    expect(await step()).toMatchObject({ state: "done", detail: { message: "It works." } });
    expect(await isStopped(database.app.db)).toBe(false);
  });

  it("stops at once when no other try can help", async () => {
    const run = vi.fn(() => Promise.reject(new NeedsAgent("The factory is not what was built.")));
    const { stop, work } = start();
    const running = work({ tries: Infinity, run });
    await untilStopped();
    stop();
    await expect(running).rejects.toThrow("stopped");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("tells a new process what the one before has noted, and does not count being stopped as a failure", async () => {
    const first = start();
    const stopped = first.work({
      tries: 1,
      run: async ({ note }, signal) => {
        await note({ transactions: [hash("a")], round: 1 });
        await note({ message: "Waiting for the review.", transactions: [hash("b"), hash("a")] }, "waiting");
        first.stop();
        signal.throwIfAborted();
        return "never";
      },
    });
    await expect(stopped).rejects.toThrow("stopped");
    expect(await step()).toMatchObject({ state: "waiting", attempt: 0 });

    await start().work({
      tries: 1,
      run: async ({ detail, note }) => {
        expect(detail).toEqual({ ...release, round: 1, message: "Waiting for the review.", transactions: [hash("a"), hash("b")] });
        await note({ transactions: [hash("c")], round: 2 });
        return "It works.";
      },
    });
    expect((await step()).detail).toEqual({ ...release, round: 2, message: "It works.", transactions: [hash("a"), hash("b"), hash("c")] });
  });

  it("can only be set back after it has given up", async () => {
    const { db } = database.app;
    expect(await setBack(db, "T1")).toBe(false);
    expect(await setBack(db, "T9")).toBe(false);
    expect(await setBack(db, "")).toBe(false);
  });
});

describe("a new release", () => {
  beforeEach(async () => {
    const { work, stop } = start();
    await work({ id: "T1", tries: 1, run: () => Promise.resolve("It works.") });
    const running = work({ id: "T2", tries: 1, run: () => Promise.reject(new Error("broken")) }).catch(() => undefined);
    await untilStopped("T2");
    stop();
    await running;
  });

  const states = async () => Promise.all(IDS.map(async (id) => (await step(id)).state));

  it("starts what has failed again, and everything else that belongs to the old one", async () => {
    await openSteps(database.app.db, IDS, next, false);
    expect(await states()).toEqual(["pending", "pending", "pending"]);
    expect(await step("T2")).toMatchObject({ attempt: 0, detail: next, startedAt: null });
  });

  it("keeps what is done when that still counts", async () => {
    await openSteps(database.app.db, IDS, next, true);
    expect(await states()).toEqual(["done", "pending", "pending"]);
    expect((await step("T1")).detail).toMatchObject(release);
  });

  it("changes nothing when it is the same one", async () => {
    await openSteps(database.app.db, IDS, release, false);
    expect(await states()).toEqual(["done", "needs_agent", "pending"]);
  });

  it("keeps nothing when the factory is another one", async () => {
    await openSteps(database.app.db, IDS, { ...release, factory: newAddress() }, true);
    expect(await states()).toEqual(["pending", "pending", "pending"]);
  });
});
