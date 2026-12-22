import { computeEpoch, hashLedger, writeLedger } from "@azara/protocol";
import type { Hex, Progress } from "@azara/protocol";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { recompute } from "./recompute.ts";

const ledger = writeLedger({
  mode: "fixed-split", chainId: 46630n, distributor: `0x${"d1".repeat(20)}`, epochId: 1n, policyHash: `0x${"ab".repeat(32)}`,
  startBlock: 100n, endBlock: 200n, periodStart: 1_000n, periodEnd: 2_000n, pool: 1_000n, minAmount: 0n,
  shares: [{ account: `0x${"0a".repeat(20)}`, share: 1n }, { account: `0x${"0b".repeat(20)}`, share: 3n }],
});

/** Runs the real worker in this thread. `structuredClone` is what a message goes through on its way. */
class LocalWorker {
  static all: LocalWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  isTerminated = false;

  constructor() {
    LocalWorker.all.push(this);
  }

  postMessage(data: unknown): void {
    queueMicrotask(() => {
      if (this.isTerminated) return;
      inside.postMessage = (message) => this.onmessage?.({ data: structuredClone(message) });
      try {
        inside.onmessage?.({ data: structuredClone(data) });
      } catch (error) {
        this.onerror?.({ message: String(error) });
      }
    });
  }

  terminate(): void {
    this.isTerminated = true;
  }
}

const inside: { onmessage: ((event: { data: unknown }) => void) | null; postMessage: (message: unknown) => void } = {
  onmessage: null,
  postMessage: () => undefined,
};

vi.stubGlobal("self", inside);
vi.stubGlobal("Worker", LocalWorker);
await import("@/workers/recompute.worker.ts");

beforeEach(() => {
  LocalWorker.all = [];
});
afterAll(() => {
  vi.unstubAllGlobals();
});

describe("recompute", () => {
  test("gives the same result as the engine, and tells how far it is", async () => {
    const reports: Progress[] = [];
    const result = await recompute(ledger, { onProgress: (progress) => reports.push(progress) });
    expect(result).toEqual(computeEpoch(ledger));
    expect(new Set(reports.map(({ stage }) => stage))).toEqual(new Set(["parse", "weights", "leaves", "tree"]));
    expect(LocalWorker.all.map(({ isTerminated }) => isTerminated)).toEqual([true]);
  });

  test("names the hash before anything else, also for a file that isn't a ledger", async () => {
    const seen: (Hex | "progress")[] = [];
    const watch = { onHash: (hash: Hex) => seen.push(hash), onProgress: () => seen.push("progress") };
    await recompute(ledger, watch);
    expect(seen.slice(0, 2)).toEqual([hashLedger(ledger), "progress"]);

    seen.length = 0;
    const photo = new TextEncoder().encode("a photo\n");
    await expect(recompute(photo, watch)).rejects.toMatchObject({ code: "BAD_HEADER" });
    expect(seen).toEqual([hashLedger(photo)]);
  });

  test("names the rule that a ledger breaks", async () => {
    await expect(recompute(ledger.slice(0, -1))).rejects.toMatchObject({ name: "AzaraError", code: "BAD_ENCODING" });
    await expect(recompute(new TextEncoder().encode("a photo\n"))).rejects.toMatchObject({ name: "AzaraError", code: "BAD_HEADER" });
    expect(LocalWorker.all.every(({ isTerminated }) => isTerminated)).toBe(true);
  });

  test("reports a worker that breaks down", async () => {
    await expect(recompute(null as unknown as Uint8Array)).rejects.toThrow("the engine stopped");
  });

  test("stops when it is cancelled, before or while it runs", async () => {
    const reason = new Error("left the page");
    await expect(recompute(ledger, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(LocalWorker.all).toHaveLength(0);

    const controller = new AbortController();
    const running = recompute(ledger, { signal: controller.signal });
    controller.abort(reason);
    await expect(running).rejects.toBe(reason);
    expect(LocalWorker.all[0]?.isTerminated).toBe(true);
  });
});
