import type { Address } from "@azara/protocol";
import { decodeAbiParameters, parseAbi } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContractBuild, ContractBuilds } from "./build.ts";
import { planContracts } from "./plan.ts";
import type { PlannedContract } from "./plan.ts";
import { verifySource } from "./verify.ts";
import type { VerifyContext } from "./verify.ts";

const address = (byte: string): Address => `0x${byte.repeat(20)}`;
const [, usd] = planContracts("staging", address("aa")) as [PlannedContract, PlannedContract];
const minter = address("bb");

const build: ContractBuild = {
  abi: parseAbi(["constructor(address minter_)"]), bytecode: "0x60806040", runtimeCode: "0x", immutables: {},
  standardJson: { language: "Solidity" }, source: "test/mocks/Tokens.sol:StagingUSD",
};

/** By default nobody has the source, and everybody takes it. */
function setUp({ signal = new AbortController().signal } = {}) {
  const explorer = { isVerified: vi.fn(() => Promise.resolve(false)), submitSource: vi.fn<VerifyContext["explorer"]["submitSource"]>(() => Promise.resolve()) };
  const sourcify = { isVerified: vi.fn(() => Promise.resolve(false)), verify: vi.fn<VerifyContext["sourcify"]["verify"]>(() => Promise.resolve()) };
  const context: VerifyContext = {
    appEnv: "staging",
    builds: { compiler: "v0.8.30+commit.73712a01", contracts: { StagingUSD: build } as ContractBuilds["contracts"] },
    operators: { publisher: address("cc"), attester: address("dd") },
    minter, explorer, sourcify, signal,
  };
  return { explorer, sourcify, verify: () => verifySource(context, usd) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

// It asks every five seconds.
describe("verifySource", { timeout: 15_000 }, () => {
  it("leaves a contract alone whose source is public already", async () => {
    const { explorer, sourcify, verify } = setUp();
    explorer.isVerified.mockResolvedValue(true);
    expect(await verify()).toEqual({ name: "StagingUSD", address: usd.address, verifiedBy: "explorer", error: null });
    expect(explorer.submitSource).not.toHaveBeenCalled();
    expect(sourcify.verify).not.toHaveBeenCalled();
  });

  it("hands the explorer all it needs, and waits until it has accepted the source", async () => {
    const { explorer, sourcify, verify } = setUp();
    explorer.isVerified.mockResolvedValueOnce(false).mockResolvedValue(true);
    expect(await verify()).toMatchObject({ verifiedBy: "explorer", error: null });
    const [submission] = explorer.submitSource.mock.calls[0] ?? [];
    expect(submission).toMatchObject({
      address: usd.address, compilerVersion: "v0.8.30+commit.73712a01", contractName: "test/mocks/Tokens.sol:StagingUSD", standardJson: '{"language":"Solidity"}',
    });
    expect(decodeAbiParameters([{ type: "address" }], submission?.constructorArgs ?? "0x")[0].toLowerCase()).toBe(minter);
    expect(sourcify.verify).not.toHaveBeenCalled();
  });

  it("turns to Sourcify when the explorer turns servers away", async () => {
    const { explorer, sourcify, verify } = setUp();
    explorer.isVerified.mockRejectedValue(new Error("the explorer answered with status 403"));
    expect(await verify()).toMatchObject({ verifiedBy: "Sourcify", error: null });
    expect(sourcify.verify.mock.calls[0]?.[0]).toMatchObject({ address: usd.address, contractName: "test/mocks/Tokens.sol:StagingUSD" });
  });

  it("turns to Sourcify when the explorer took the source but never shows it", async () => {
    const { explorer, sourcify, verify } = setUp();
    vi.spyOn(Date, "now").mockReturnValueOnce(0).mockReturnValue(10 * 60_000);
    sourcify.isVerified.mockResolvedValue(true);
    expect(await verify()).toMatchObject({ verifiedBy: "Sourcify", error: null });
    expect(explorer.submitSource).toHaveBeenCalledOnce();
    expect(sourcify.verify).not.toHaveBeenCalled();
  });

  it("says why nobody took the source", async () => {
    const { explorer, sourcify, verify } = setUp();
    explorer.submitSource.mockRejectedValue(new Error("the explorer refused the source: unknown compiler"));
    sourcify.verify.mockRejectedValue(new Error("no answer from https://sourcify.example/server?key=1"));
    expect(await verify()).toEqual({
      name: "StagingUSD", address: usd.address, verifiedBy: null,
      error: "explorer: the explorer refused the source: unknown compiler. Sourcify: no answer from https://sourcify.example/…",
    });
  });

  it("asks nobody else once it has to stop", async () => {
    const stop = new AbortController();
    const { explorer, sourcify, verify } = setUp({ signal: stop.signal });
    explorer.submitSource.mockImplementation(() => {
      stop.abort(new Error("received SIGTERM"));
      return Promise.resolve();
    });
    await expect(verify()).rejects.toThrow("received SIGTERM");
    expect(sourcify.verify).not.toHaveBeenCalled();
  });
});
