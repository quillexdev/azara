import "@/test/settings.ts";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi, EPOCH_STATUSES, factoryAbi } from "@azara/protocol/abi";
import {
  createPublicClient, custom, decodeFunctionData, encodeFunctionData, encodeFunctionResult, erc20Abi, HttpRequestError, multicall3Abi, toHex,
} from "viem";
import { describe, expect, test } from "vitest";
import { chain } from "@/lib/chain.ts";
import * as onChain from "./on-chain.ts";

const FACTORY = "0xfac7000000000000000000000000000000000001";
const DISTRIBUTOR = "0x0a11ce0000000000000000000000000000000001";
const TOKEN: Address = `0x${"70".repeat(20)}`;
const [OWNER, NEXT, PUBLISHER, ATTESTER] = [`0x${"aa".repeat(20)}`, `0x${"bb".repeat(20)}`, `0x${"cc".repeat(20)}`, `0x${"dd".repeat(20)}`] as const;
const [HASH, NEXT_HASH, ZERO_HASH] = [`0x${"ab".repeat(32)}`, `0x${"cd".repeat(32)}`, `0x${"00".repeat(32)}`] as const;

const QUIET: Record<string, unknown> = {
  owner: OWNER, pendingOwner: ZERO_ADDRESS, publisher: PUBLISHER, attester: ATTESTER, pendingRoles: [ZERO_ADDRESS, ZERO_ADDRESS, 0n],
  policyHash: HASH, pendingPolicy: [ZERO_HASH, 0n], nextPeriodStart: 700n, epochCount: 0n,
};
const epoch = {
  root: HASH, dataHash: HASH, policyHash: HASH, total: 12n, claimed: 0n, periodStart: 100n, periodEnd: 700n, proposedAt: 710n, claimableAt: 0n,
  expiresAt: 0n, stored: 1,
};

type Network = { state?: Record<string, unknown>; hasFactory?: boolean; token?: { decimals?: number; balance?: bigint; symbol?: Hex }; code?: Hex | undefined; isSilent?: boolean };

function network({ state = {}, hasFactory = true, token = {}, code, isSilent = false }: Network) {
  const answers = { ...QUIET, ...state };
  const call = ({ to, data }: { to: Address; data: Hex }): Hex => {
    if (to === chain.contracts?.multicall3?.address) {
      if (isSilent) throw new HttpRequestError({ url: "http://node.example" });
      const { args } = decodeFunctionData({ abi: multicall3Abi, data });
      const calls = args[0] as readonly { callData: Hex }[];
      return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result: calls.map(({ callData }) => askToken(callData)) });
    }
    if (to === FACTORY) {
      if (!hasFactory) return "0x";
      const { functionName } = decodeFunctionData({ abi: factoryAbi, data });
      return encodeFunctionResult({ abi: factoryAbi, functionName, result: { publisher: NEXT, attester: OWNER }[functionName as "publisher" | "attester"] });
    }
    const { functionName } = decodeFunctionData({ abi: distributorAbi, data });
    return encodeFunctionResult({ abi: distributorAbi, functionName, result: answers[functionName] as never });
  };
  const askToken = (data: Hex) => {
    const { functionName } = decodeFunctionData({ abi: erc20Abi, data });
    if (functionName === "symbol" && token.symbol !== undefined) return { success: true, returnData: token.symbol };
    const result = { symbol: "ROSE", decimals: token.decimals, balanceOf: token.balance }[functionName as "symbol" | "decimals" | "balanceOf"];
    if (result === undefined) return { success: false, returnData: "0x" as const };
    return { success: true, returnData: encodeFunctionResult({ abi: erc20Abi, functionName, result }) };
  };
  return createPublicClient({
    chain,
    transport: custom({
      request: ({ method, params }: { method: string; params: readonly never[] }) => Promise.resolve().then(() => {
        if (method === "eth_getCode") return code ?? "0x";
        if (method === "eth_getBalance") return toHex(9n);
        if (method === "eth_call") return call(params[0] as never);
        throw new Error(`unexpected ${method}`);
      }),
    }, { retryCount: 0 }),
  });
}

describe("a distributor", () => {
  test("without changes has an owner and nothing that is waiting", async () => {
    expect(await onChain.readOnChain(network({}), FACTORY, DISTRIBUTOR)).toEqual({
      owner: OWNER, pendingOwner: null, publisher: PUBLISHER, attester: ATTESTER, pendingOperators: null, policyHash: HASH, pendingPolicy: null,
      azara: { publisher: NEXT, attester: OWNER }, nextPeriodStart: 700, latest: null,
    });
  });

  test("is still described when this site has the address of a factory that isn't there", async () => {
    expect(await onChain.readOnChain(network({ hasFactory: false }), FACTORY, DISTRIBUTOR)).toMatchObject({ owner: OWNER, azara: null });
  });

  test("with every kind of change names all of them, in lower case", async () => {
    const state = {
      pendingOwner: NEXT, pendingRoles: [NEXT, OWNER, 900n], pendingPolicy: [NEXT_HASH, 950n], epochCount: 3n, statusOf: EPOCH_STATUSES.indexOf("Review"),
      epoch: { ...epoch, claimableAt: 800n },
    };
    expect(await onChain.readOnChain(network({ state }), FACTORY, DISTRIBUTOR)).toMatchObject({
      pendingOwner: NEXT, pendingOperators: { publisher: NEXT, attester: OWNER, effectiveAt: 900 }, pendingPolicy: { policyHash: NEXT_HASH, effectiveAt: 950 },
      latest: { id: 3, status: "Review", total: 12n, periodStart: 100, periodEnd: 700, claimableAt: 800 },
    });
  });

  test("with a proposal that nobody has confirmed doesn't say when claims open", async () => {
    const state = { epochCount: 1n, statusOf: EPOCH_STATUSES.indexOf("Proposed"), epoch };
    expect((await onChain.readOnChain(network({ state }), FACTORY, DISTRIBUTOR)).latest).toMatchObject({ status: "Proposed", claimableAt: null });
  });
});

describe("a token that was sent by mistake", () => {
  const code = "0x6080";

  test("is counted in its own units", async () => {
    expect(await onChain.readForeign(network({ code, token: { decimals: 6, balance: 7n } }), DISTRIBUTOR, TOKEN)).toEqual({ symbol: "ROSE", decimals: 6, balance: 7n });
    expect(await onChain.readForeign(network({}), DISTRIBUTOR, ZERO_ADDRESS)).toEqual({ symbol: "ETH", decimals: 18, balance: 9n });
  });

  test("can have a symbol that isn't a text", async () => {
    const symbol = `0x${"4d4b52".padEnd(64, "0")}` as const;
    expect(await onChain.readForeign(network({ code, token: { decimals: 18, balance: 7n, symbol } }), DISTRIBUTOR, TOKEN)).toMatchObject({ symbol: "tokens", balance: 7n });
  });

  test("isn't one when there is no contract, or another kind of contract", async () => {
    expect(await onChain.readForeign(network({}), DISTRIBUTOR, TOKEN)).toBeNull();
    expect(await onChain.readForeign(network({ code }), DISTRIBUTOR, TOKEN)).toBeNull();
  });

  test("is unknown, and not refused, while the node is silent", async () => {
    await expect(onChain.readForeign(network({ code, isSilent: true }), DISTRIBUTOR, TOKEN)).rejects.toThrow();
  });
});

const abi = distributorAbi;
test.each([
  [onChain.cancelEpoch(DISTRIBUTOR, 7), encodeFunctionData({ abi, functionName: "cancel", args: [7n] })],
  [onChain.schedulePolicy(DISTRIBUTOR, HASH), encodeFunctionData({ abi, functionName: "schedulePolicy", args: [HASH] })],
  [onChain.cancelPolicy(DISTRIBUTOR), encodeFunctionData({ abi, functionName: "cancelScheduledPolicy" })],
  [onChain.scheduleOperators(DISTRIBUTOR, PUBLISHER, ATTESTER), encodeFunctionData({ abi, functionName: "scheduleRoles", args: [PUBLISHER, ATTESTER] })],
  [onChain.cancelOperators(DISTRIBUTOR), encodeFunctionData({ abi, functionName: "cancelScheduledRoles" })],
  [onChain.applyOperators(DISTRIBUTOR), encodeFunctionData({ abi, functionName: "applyRoles" })],
  [onChain.offerOwnership(DISTRIBUTOR, NEXT), encodeFunctionData({ abi, functionName: "transferOwnership", args: [NEXT] })],
  [onChain.offerOwnership(DISTRIBUTOR, null), encodeFunctionData({ abi, functionName: "transferOwnership", args: [ZERO_ADDRESS] })],
  [onChain.acceptOwnership(DISTRIBUTOR), encodeFunctionData({ abi, functionName: "acceptOwnership" })],
  [onChain.returnToken(DISTRIBUTOR, TOKEN, OWNER, 5n), encodeFunctionData({ abi, functionName: "rescue", args: [TOKEN, OWNER, 5n] })],
])("transaction %# goes to the distributor and says what it should", (call, data) => {
  expect(call.to).toBe(DISTRIBUTOR);
  expect(encodeFunctionData(call)).toBe(data);
});
