import "@/test/settings.ts";
import { computeEpoch, hashLedger, writeLedger } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi, EPOCH_STATUSES, factoryAbi } from "@azara/protocol/abi";
import type { EpochStatus } from "@azara/protocol/abi";
import { createPublicClient, custom, decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, numberToHex } from "viem";
import { describe, expect, test, vi } from "vitest";
import { chain } from "../chain.ts";
import type { ChainClient } from "../chain.ts";
import { settings } from "../config.ts";
import { ApiError, CHAIN_SILENT } from "../errors.ts";
import type { recompute } from "../recompute.ts";
import { differences } from "./compare.ts";
import { MOST_BYTES } from "./limits.ts";
import { recomputeEpoch } from "./run.ts";
import type { Facts, Job, Outcome, Report, Tools } from "./run.ts";
import { reportUrl, STATUS_NOTES, stepsOf, verdictOf } from "./words.ts";

const DISTRIBUTOR: Address = `0x${"d1".repeat(20)}`;
const PROPOSE_TX: Hex = `0x${"11".repeat(32)}`;
const OTHER_HASH: Hex = `0x${"cd".repeat(32)}`;
const EPOCH = { distributor: DISTRIBUTOR, id: 6 };
const ETH = { address: `0x${"00".repeat(20)}`, symbol: "ETH", name: "Ether", decimals: 18 } as const;

const input = {
  mode: "fixed-split", chainId: 46630n, distributor: DISTRIBUTOR, epochId: 6n, policyHash: `0x${"ab".repeat(32)}`,
  startBlock: 100n, endBlock: 200n, periodStart: 1_000n, periodEnd: 2_000n, pool: 1_000n, minAmount: 0n,
  shares: [{ account: `0x${"0a".repeat(20)}`, share: 1n }, { account: `0x${"0b".repeat(20)}`, share: 3n }],
} as const;
const ledger = writeLedger(input);
const truth = computeEpoch(ledger);

// ------------------------------------------------ a chain that can lie

type World = {
  root?: Hex;
  dataHash?: Hex;
  total?: bigint;
  status?: EpochStatus;
  /** What the publisher put into the event of the proposal. */
  recipients?: number;
  /** Whose event the receipt holds. */
  event?: { distributor: Address; id: bigint };
  hasReceipt?: boolean;
  isDistributor?: boolean;
  hasFactory?: boolean;
  isSilent?: boolean;
};

function chainOf(world: World): ChainClient {
  const answer = (method: string, params: readonly unknown[]): unknown => {
    if (world.isSilent === true) throw new Error("fetch failed");
    if (method === "eth_getTransactionReceipt") return world.hasReceipt === false ? null : receiptOf(world);
    if (method !== "eth_call") throw new Error(`unexpected ${method}`);
    const { to, data } = params[0] as { to: Address; data: Hex };
    if (to === settings.factory) {
      if (world.hasFactory === false) return "0x";
      return encodeFunctionResult({ abi: factoryAbi, functionName: "isDistributor", result: world.isDistributor ?? true });
    }
    const { functionName, args } = decodeFunctionData({ abi: distributorAbi, data });
    if (functionName === "epoch") return encodeFunctionResult({ abi: distributorAbi, functionName, result: stored(world) });
    if (functionName !== "statusOf") throw new Error(`unexpected ${functionName}`);
    const status = to === DISTRIBUTOR && args[0] === 6n ? (world.status ?? "Open") : "None";
    return encodeFunctionResult({ abi: distributorAbi, functionName, result: EPOCH_STATUSES.indexOf(status) });
  };
  return createPublicClient({
    chain,
    transport: custom(
      { request: ({ method, params = [] }: { method: string; params?: readonly unknown[] }) => Promise.resolve().then(() => answer(method, params)) },
      { retryCount: 0 },
    ),
  });
}

const stored = ({ root = truth.root, dataHash = truth.dataHash, total = truth.total }: World) => ({
  root, dataHash, policyHash: input.policyHash, total, claimed: 0n, periodStart: 1_000n, periodEnd: 2_000n, proposedAt: 2_100n,
  claimableAt: 2_200n, expiresAt: 9_000n, stored: 3,
});

function receiptOf({ recipients = 2, event = { distributor: DISTRIBUTOR, id: 6n } }: World) {
  const place = { blockHash: OTHER_HASH, blockNumber: "0x10", transactionHash: PROPOSE_TX, transactionIndex: "0x0" };
  const data = encodeAbiParameters(
    ["uint64", "uint64", "uint64", "uint64", "uint32", "bytes32", "string"].map((type) => ({ type })),
    [1_000n, 2_000n, 100n, 200n, recipients, input.policyHash, "https://api.example/ledger"],
  );
  const topics = encodeEventTopics({ abi: distributorAbi, eventName: "EpochContext", args: { epochId: event.id } });
  return {
    ...place, status: "0x1", from: DISTRIBUTOR, to: DISTRIBUTOR, gasUsed: "0x1", cumulativeGasUsed: "0x1", effectiveGasPrice: "0x1",
    type: "0x2", contractAddress: null, logsBloom: "0x",
    logs: [{ ...place, address: event.distributor, topics, data, logIndex: numberToHex(0), removed: false }],
  };
}

// --------------------------------------------------------- the recompute

/** The engine without a worker. */
const engine: typeof recompute = async (bytes, options) => {
  await Promise.resolve();
  options?.signal?.throwIfAborted();
  options?.onHash?.(hashLedger(bytes));
  return computeEpoch(bytes, options?.onProgress);
};

const facts: Facts = { proposeTx: PROPOSE_TX, asset: ETH, token: null, ledgerBytes: ledger.length };

type Given = { job?: Partial<Job>; served?: Uint8Array; tools?: Partial<Tools>; signal?: AbortSignal };

async function start(world: World = {}, { job, served = ledger, tools, signal = new AbortController().signal }: Given = {}) {
  const reports: Report[] = [];
  const load = vi.fn<Tools["ledger"]>((_hash, options) => {
    options?.onProgress?.(served.length);
    return Promise.resolve(served);
  });
  const outcome = await recomputeEpoch(
    { epoch: EPOCH, file: null, describe: () => Promise.resolve(facts), ...job },
    { signal, onReport: (report) => reports.push(report) },
    { client: chainOf(world), ledger: load, recompute: engine, ...tools },
  );
  return { outcome, reports, load };
}

function computation(outcome: Outcome) {
  if (outcome.kind !== "computed") throw new Error(`the outcome is ${outcome.kind}`);
  return outcome;
}

const steps = (reports: readonly Report[]) => reports.map(({ step }) => step).filter((step, index, all) => step !== all[index - 1]);
const differing = (outcome: Outcome) => differences(computation(outcome).comparisons ?? []).map(({ value }) => value);
/** With one digit of an amount or an address changed, as somebody would who wants to steal. */
const changed = (from: string, to: string) => new TextEncoder().encode(new TextDecoder().decode(ledger).replace(from, to));

describe("an epoch that is as it should be", () => {
  test("matches, and every step is told in its order", async () => {
    const { outcome, reports, load } = await start();
    const { isMatch, comparisons, computed, refused } = computation(outcome);
    expect({ isMatch, refused, root: computed.result?.root }).toEqual({ isMatch: true, refused: null, root: truth.root });
    expect(comparisons?.map(({ value }) => value)).toEqual([
      "hash", "root", "total", "recipients", "chain", "distributor", "epoch", "policy", "start", "end",
    ]);
    expect(steps(reports)).toEqual(stepsOf(false));
    expect(load.mock.calls.map(([hash]) => hash)).toEqual([truth.dataHash]);
    expect(reports.at(-1)).toMatchObject({ step: "tree", part: 1, bytes: ledger.length, payouts: 2, drawn: { leaves: 1, tree: 1, isMatch: null } });
    expect(verdictOf(computation(outcome), false)).toMatchObject({ title: "Match", isReportable: false });
  });

  test.each([
    ["the API says nothing", { job: { describe: () => Promise.resolve(null) } }, {}],
    ["the API names a transaction that doesn't exist", {}, { hasReceipt: false }],
    ["the API names the proposal of another epoch", {}, { event: { distributor: DISTRIBUTOR, id: 5n }, recipients: 9 }],
    ["a stranger's contract claims to be this one", {}, { event: { distributor: `0x${"66".repeat(20)}`, id: 6n }, recipients: 9 }],
  ] satisfies [string, Given, World][])("still matches when %s, only without the number of recipients", async (_, given, world) => {
    const { outcome } = await start(world, given);
    expect(computation(outcome).isMatch).toBe(true);
    expect(computation(outcome).comparisons?.map(({ value }) => value)).not.toContain("recipients");
  });

  test.each([
    ["Open", undefined],
    ["Review", "The issuer can still stop this epoch."],
    ["Cancelled", "This epoch was cancelled, so nobody can claim from it."],
  ] satisfies [EpochStatus, string | undefined][])("matches whatever became of it, and says what: %s", async (status, note) => {
    const { isMatch, status: shown } = computation((await start({ status })).outcome);
    expect({ isMatch, note: shown === null ? null : STATUS_NOTES[shown] }).toEqual({ isMatch: true, note });
  });
});

describe("there is no match", () => {
  test.each([
    ["a wrong root", { root: OTHER_HASH }, ["root"]],
    ["a wrong total", { total: 999n }, ["total"]],
    ["a wrong number of recipients", { recipients: 3 }, ["recipients"]],
    ["the hash of another ledger", { dataHash: OTHER_HASH }, ["hash"]],
  ] satisfies [string, World, string[]][])("for %s on chain", async (_, world, expected) => {
    const { outcome } = await start(world);
    expect(computation(outcome).isMatch).toBe(false);
    expect(differing(outcome)).toEqual(expected);
    expect(verdictOf(computation(outcome), false)).toMatchObject({ title: "No match", isReportable: true });
  });

  test("for a ledger that pays somebody more", async () => {
    const { outcome } = await start({}, { served: changed("0a0a,1", "0a0a,2") });
    expect(differing(outcome)).toEqual(["hash", "root"]);
    expect(verdictOf(computation(outcome), false).text).toBe(
      "Your browser reached a different root. Don't rely on this epoch, and report it.",
    );
    const report = new URL(reportUrl(computation(outcome)));
    expect(report.href).toMatch(/^https:\/\/github\.com\/quillexdev\/azara\/issues\/new\?/);
    const body = report.searchParams.get("body") ?? "";
    for (const part of [DISTRIBUTOR, "Epoch: 6", truth.root, truth.dataHash, computation(outcome).computed.hash]) expect(body).toContain(part);
  });

  test("for a ledger with a change that leaves the root as it is", async () => {
    // The window decides nothing in a fixed list.
    const { outcome } = await start({}, { served: changed("window,100", "window,101") });
    expect(differing(outcome)).toEqual(["hash"]);
    expect(verdictOf(computation(outcome), false).text).toMatch(/^Azara's server sent something other than the ledger/);
  });

  test("for a file that the engine refuses", async () => {
    const { outcome, reports } = await start({}, { served: changed("end,2", "end,3") });
    expect(computation(outcome)).toMatchObject({ isMatch: false, refused: "BAD_END", computed: { result: null } });
    expect(differing(outcome)).toEqual(["hash"]);
    expect(steps(reports)).toEqual(["chain", "ledger", "hash", "compute"]);
    expect(verdictOf(computation(outcome), false).text).toMatch(/it can't be computed/);
  });

  test("for something other than a ledger, even if its hash is on chain", async () => {
    const page = new TextEncoder().encode("<!DOCTYPE html>\n");
    const { outcome } = await start({ dataHash: hashLedger(page) }, { served: page });
    expect(differing(outcome)).toEqual([]);
    expect(computation(outcome)).toMatchObject({ isMatch: false, refused: "BAD_HEADER" });
    expect(verdictOf(computation(outcome), false).text).toMatch(/isn't a valid ledger/);
  });
});

describe("no answer is no verdict", () => {
  test("when the chain is silent", async () => {
    await expect(start({ isSilent: true })).rejects.toMatchObject({ explanation: { text: CHAIN_SILENT, action: "retry" } });
  });

  test("when Azara doesn't have the ledger", async () => {
    const gone = new ApiError("LEDGER_NOT_FOUND", "gone");
    await expect(start({}, { tools: { ledger: () => Promise.reject(gone) } })).rejects.toBe(gone);
  });

  test("when the engine breaks down", async () => {
    const crash = new Error("the engine stopped");
    await expect(start({}, { tools: { recompute: () => Promise.reject(crash) } })).rejects.toBe(crash);
  });

  test.each([
    ["no-epoch", { status: "None" }], ["no-distributor", { isDistributor: false }], ["no-distributor", { hasFactory: false }],
  ] satisfies [string, World][])("when the chain has nothing: %s", async (missing, world) => {
    const { outcome, load } = await start(world);
    expect(outcome).toEqual({ kind: "missing", epoch: EPOCH, missing });
    expect(load).not.toHaveBeenCalled();
  });
});

describe("a file of the visitor", () => {
  const upload = (bytes: Uint8Array, job: Partial<Job> = {}): Given => ({ job: { epoch: null, file: new Blob([new Uint8Array(bytes)]), ...job } });

  test("names its epoch, and is never downloaded", async () => {
    const { outcome, reports, load } = await start({}, upload(ledger));
    expect(computation(outcome)).toMatchObject({ epoch: EPOCH, isMatch: true });
    expect(steps(reports)).toEqual(stepsOf(true));
    expect(load).not.toHaveBeenCalled();
  });

  test.each([
    ["another network", writeLedger({ ...input, chainId: 1n }), {}, "other-chain"],
    ["an epoch that nobody has proposed", writeLedger({ ...input, epochId: 7n }), {}, "no-epoch"],
    ["an epoch that can't exist", writeLedger({ ...input, epochId: 2n ** 200n }), {}, "no-epoch"],
    ["a contract that isn't from Azara", ledger, { isDistributor: false }, "no-distributor"],
  ] satisfies [string, Uint8Array, World, string][])("from %s is computed, but not compared", async (_, bytes, world, missing) => {
    const { outcome } = await start(world, upload(bytes));
    expect(computation(outcome)).toMatchObject({ missing, comparisons: null, isMatch: null, status: null, computed: { hash: hashLedger(bytes) } });
    expect(verdictOf(computation(outcome), true)).toMatchObject({ title: "Computed", isReportable: false });
  });

  test("of another network isn't looked up anywhere", async () => {
    const ask = vi.fn<Job["describe"]>();
    await start({ isSilent: true }, upload(writeLedger({ ...input, chainId: 1n }), { describe: ask }));
    expect(ask).not.toHaveBeenCalled();
  });

  test("for another epoch than the one that was named is no match, and nothing to report", async () => {
    const { outcome } = await start({}, upload(writeLedger({ ...input, epochId: 7n }), { epoch: EPOCH }));
    expect(differing(outcome)).toEqual(expect.arrayContaining(["hash", "root", "epoch"]));
    expect(verdictOf(computation(outcome), true)).toEqual({
      title: "No match", text: "This file isn't the ledger whose hash is stored on chain for epoch 6.", isReportable: false,
    });
  });

  test("that is the right one, for an epoch with a wrong root, is something to report", async () => {
    const { outcome } = await start({ root: OTHER_HASH }, upload(ledger));
    expect(verdictOf(computation(outcome), true)).toMatchObject({ title: "No match", isReportable: true });
  });

  test("that is a photo isn't a ledger", async () => {
    for (const bytes of [new Uint8Array(), new TextEncoder().encode("a photo"), new Uint8Array(9_000).fill(0xff)]) {
      expect((await start({}, upload(bytes))).outcome).toEqual({ kind: "not-a-ledger" });
    }
  });
});

describe("a ledger of more than 40 MB is left to a computer", () => {
  const endless: Tools["ledger"] = (_hash, options) =>
    new Promise((_resolve, reject) => {
      options?.signal?.addEventListener("abort", () => {
        reject(options.signal?.reason as Error);
      });
      for (let received = 0; received <= MOST_BYTES; received += 9_000_000) options?.onProgress?.(received + 9_000_000);
    });

  test("when the API names its size", async () => {
    const { outcome, reports, load } = await start({}, { job: { describe: () => Promise.resolve({ ...facts, ledgerBytes: MOST_BYTES + 1 }) } });
    expect(outcome).toEqual({ kind: "too-large", epoch: EPOCH, bytes: MOST_BYTES + 1 });
    expect(steps(reports)).toEqual(["chain", "ledger"]);
    expect(load).not.toHaveBeenCalled();
  });

  test("when the download turns out to be larger than announced", async () => {
    const { outcome } = await start({}, { tools: { ledger: endless } });
    expect(outcome).toMatchObject({ kind: "too-large", epoch: EPOCH });
  });

  test("when it is a file, without reading all of it", async () => {
    const file = new Blob([new Uint8Array(ledger)]);
    Object.defineProperty(file, "size", { value: MOST_BYTES + 1 });
    const read = vi.spyOn(file, "arrayBuffer");
    expect((await start({}, { job: { epoch: null, file } })).outcome).toEqual({ kind: "too-large", epoch: EPOCH, bytes: MOST_BYTES + 1 });
    expect(read).not.toHaveBeenCalled();
  });
});

describe("leaving the page stops everything", () => {
  const reason = new Error("left the page");

  test("while the ledger is on its way", async () => {
    const controller = new AbortController();
    const load: Tools["ledger"] = (_hash, options) => {
      controller.abort(reason);
      return Promise.reject(options?.signal?.reason as Error);
    };
    await expect(start({}, { signal: controller.signal, tools: { ledger: load } })).rejects.toBe(reason);
  });

  test("before the chain is asked", async () => {
    const controller = new AbortController();
    const leave = () => {
      controller.abort(reason);
      return Promise.resolve(facts);
    };
    const engineRuns = vi.fn(engine);
    await expect(start({}, { signal: controller.signal, job: { describe: leave }, tools: { recompute: engineRuns } })).rejects.toBe(reason);
    expect(engineRuns).not.toHaveBeenCalled();
  });
});
