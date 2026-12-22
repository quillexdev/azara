// Publishing the source of the contracts, when nobody wants to take it yet.
import type * as Shared from "@azara/shared";
import { pause } from "@azara/shared";
import { beforeEach, expect, it, vi } from "vitest";
import { verifySource } from "../contracts/verify.ts";
import { newAddress } from "../testing/setup.ts";
import type { Ops } from "./context.ts";
import { publishSources } from "./deployment.ts";

vi.mock("@azara/shared", async (load) => ({ ...(await load<typeof Shared>()), pause: vi.fn() }));
vi.mock("../contracts/verify.ts", () => ({ verifySource: vi.fn() }));

const MINUTE = 60_000;
const ops = {
  config: { appEnv: "staging", chainId: 46_630, explorerApiUrl: "http://127.0.0.1:9/api" }, treasury: newAddress(), builds: {},
  operators: { publisher: newAddress(), attester: newAddress() }, minter: newAddress(),
} as unknown as Ops;

/** What was tried, and what /launch showed meanwhile. */
let asked: string[];
let notes: unknown[];

beforeEach(() => {
  vi.mocked(pause).mockReset().mockResolvedValue(undefined);
  asked = [];
  notes = [];
});

/** Each contract is taken at this attempt. */
const publish = (takenAt: Record<string, number>, signal = new AbortController().signal) => {
  vi.mocked(verifySource).mockImplementation((_, { name, address }) => {
    asked.push(name);
    const attempt = asked.filter((one) => one === name).length;
    const isTaken = attempt >= (takenAt[name] ?? 1);
    return Promise.resolve({ name, address, verifiedBy: isTaken ? "explorer" : null, error: isTaken ? null : "explorer: it is busy" });
  });
  return publishSources(ops, { detail: {}, note: (change, state) => {
    notes.push([state, change.message]);
    return Promise.resolve();
  } }, signal);
};
const pauses = () => vi.mocked(pause).mock.calls.map(([ms]) => ms / MINUTE);

it("asks again only about what nobody has taken yet", async () => {
  await expect(publish({ StagingUSD: 3 })).resolves.toBe("Anybody can read the source of AzaraFactory, StagingToken, StagingUSD.");
  expect(asked).toEqual(["AzaraFactory", "StagingUSD", "StagingToken", "StagingUSD", "StagingUSD"]);
  expect(notes).toEqual(Array.from({ length: 2 }, () => ["waiting", "Nobody took the source yet. StagingUSD: explorer: it is busy"]));
  expect(pauses()).toEqual([2, 4]);
});

it("gives up after ten attempts, which take more than sixteen hours", async () => {
  await expect(publish({ AzaraFactory: 11 })).rejects.toThrow("Nobody took the source yet. AzaraFactory: explorer: it is busy");
  expect(asked.filter((name) => name === "AzaraFactory")).toHaveLength(10);
  expect(pauses()).toEqual([2, 4, 8, 16, 32, 64, 128, 256, 480]);
});

it("ends with the program", async () => {
  const stop = new AbortController();
  vi.mocked(pause).mockImplementation(() => {
    stop.abort(new Error("stopped"));
    return Promise.resolve();
  });
  await expect(publish({ AzaraFactory: 5 }, stop.signal)).rejects.toThrow("stopped");
  expect(pauses()).toEqual([2]);
});

it("has nothing to do where nobody could read it", async () => {
  await expect(publishSources({ ...ops, config: { ...ops.config, explorerApiUrl: null } }, { detail: {}, note: () => Promise.resolve() }, new AbortController().signal))
    .resolves.toBe("This network has no explorer.");
  expect(asked).toEqual([]);
});
