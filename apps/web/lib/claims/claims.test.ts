import "@/test/settings.ts";
import { buildTree, hashLeaf, hexToBytes, proofAt } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi, factoryAbi } from "@azara/protocol/abi";
import {
  createPublicClient, custom, decodeFunctionData, encodeAbiParameters, encodeErrorResult, encodeEventTopics,
  encodeFunctionData, encodeFunctionResult, parseAbi,
} from "viem";
import { describe, expect, test } from "vitest";
import { chain } from "@/lib/chain.ts";
import type { ChainClient } from "@/lib/chain.ts";
import { settings } from "@/lib/config.ts";
import { REVERT_TEXT } from "@/lib/revert-text.ts";
import { batchesOf, checkClaims, claimAll, claimedIn, claimTo, costOf } from "./claims.ts";
import type { Payout } from "./payouts.ts";
import { payoutKey } from "./payouts.ts";

const ACCOUNT = "0x52fa8a7bd1c4e0f1a2b3c4d5e6f708192a3b91c4";
const OTHER = "0x1111111111111111111111111111111111111111";
const DISTRIBUTOR = "0x0a11ce0000000000000000000000000000000001";
const STRANGER = "0x0a11ce0000000000000000000000000000000bad";
const MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11";
const ETH = { address: `0x${"00".repeat(20)}`, symbol: "ETH", name: "Ether", decimals: 18 } as const;
const USDG = { address: `0x${"5d".repeat(20)}`, symbol: "USDG", name: "Global Dollar", decimals: 6 } as const;

const multicallAbi = parseAbi([
  "struct Call { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call[] calls) external payable returns (Result[] returnData)",
]);

/** An epoch that owes this account 5 and somebody else 7. */
function epochOf(epochId: number, distributor: Address = DISTRIBUTOR) {
  const leaf = (account: Address, amount: bigint) =>
    hexToBytes(hashLeaf({ chainId: 46_630n, distributor, epochId: BigInt(epochId), account, amount }));
  const tree = buildTree([leaf(ACCOUNT, 5n), leaf(OTHER, 7n)]);
  const payout: Payout = {
    distributor, distributorName: null, asset: ETH, epochId, status: "claimable", amount: "5", claimableAt: 1, expiresAt: 2,
    proof: proofAt(tree, tree.treeIndexes[0] ?? 0), claim: null,
  };
  return { root: tree.root, payout };
}

/** The errors of the token come through as they are, in whatever bytes. */
type Refusals = Record<number, "AlreadyClaimed" | "TransferFailed" | "WrongStatus" | Hex>;

const isBytes = (refusal: Refusals[number]): refusal is Hex => refusal.startsWith("0x");

function refusalData(refusal: Refusals[number]): Hex {
  if (isBytes(refusal)) return refusal;
  if (refusal !== "WrongStatus") return encodeErrorResult({ abi: distributorAbi, errorName: refusal });
  return encodeErrorResult({ abi: distributorAbi, errorName: refusal, args: [4n, 5] });
}

/** A chain with one distributor, on which some claims would fail. */
function network({ refusals = {}, roots = {}, answer }: { refusals?: Refusals; roots?: Record<number, Hex>; answer?: () => never } = {}) {
  const requests: string[] = [];
  const claimResult = (callData: Hex) => {
    const { functionName, args } = decodeFunctionData({ abi: distributorAbi, data: callData });
    if (functionName !== "claim") throw new Error(`unexpected ${functionName}`);
    const refusal = refusals[Number(args[0])];
    if (refusal === undefined) return { success: true, returnData: "0x" } as const;
    return { success: false, returnData: refusalData(refusal) } as const;
  };
  const call = ({ to, data }: { to: Address; data: Hex }): Hex => {
    if (to === settings.factory) {
      const { functionName, args } = decodeFunctionData({ abi: factoryAbi, data });
      if (functionName !== "isDistributor") throw new Error(`unexpected ${functionName}`);
      return encodeFunctionResult({ abi: factoryAbi, functionName, result: args[0].toLowerCase() === DISTRIBUTOR });
    }
    if (to === MULTICALL) {
      const { args } = decodeFunctionData({ abi: multicallAbi, data });
      expect(args[0].every(({ allowFailure }) => allowFailure)).toBe(true);
      return encodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", result: args[0].map(({ callData }) => claimResult(callData)) });
    }
    const { args } = decodeFunctionData({ abi: distributorAbi, data });
    const id = Number(args[0]);
    const zero = `0x${"00".repeat(32)}` as const;
    return encodeFunctionResult({
      abi: distributorAbi, functionName: "epoch",
      result: {
        root: roots[id] ?? epochOf(id, to).root, dataHash: zero, policyHash: zero, total: 12n, claimed: 0n, periodStart: 0n,
        periodEnd: 0n, proposedAt: 0n, claimableAt: 0n, expiresAt: 0n, stored: 1,
      },
    });
  };
  const client: ChainClient = createPublicClient({
    chain,
    transport: custom({
      request: ({ method, params = [] }: { method: string; params?: readonly { to: Address; data: Hex }[] }) => {
        requests.push(method);
        return Promise.resolve().then(() => {
          answer?.();
          const [request] = params;
          if (method === "eth_call" && request !== undefined) return call(request);
          if (method === "eth_gasPrice") return "0x64"; // 100 wei
          if (method === "eth_estimateGas") return "0x186a0"; // 100,000
          throw new Error(`unexpected ${method}`);
        });
      },
    }, { retryCount: 0 }),
  });
  return { client, requests };
}

const check = (client: ChainClient, payouts: readonly Payout[]) => checkClaims(client, ACCOUNT, payouts);

describe("before anything is sent", () => {
  test("a payout that belongs to its epoch and would work is ready", async () => {
    const payouts = [epochOf(1).payout, epochOf(2).payout];
    expect(await check(network().client, payouts)).toEqual({ ready: payouts, claimed: [], refused: [] });
  });

  test("an amount, a proof or a distributor that the server made up is refused without asking the contract", async () => {
    const { payout } = epochOf(1);
    const { client, requests } = network();
    const wrong = [
      { ...payout, amount: "6" }, { ...payout, proof: [] }, { ...payout, proof: [`0x${"ab".repeat(32)}` as const] },
      { ...epochOf(1, STRANGER).payout },
    ];
    const { ready, refused } = await check(client, wrong);
    expect(ready).toEqual([]);
    expect(refused.map(({ explanation }) => explanation.text)).toEqual([
      REVERT_TEXT.InvalidProof, REVERT_TEXT.InvalidProof, REVERT_TEXT.InvalidProof, REVERT_TEXT.UnknownDistributor,
    ]);
    // Two reads of distributors and four of epochs, and no simulation of a claim.
    expect(requests).toEqual(Array(6).fill("eth_call"));
  });

  test("a payout of an epoch that isn't there is refused", async () => {
    const { client } = network({ roots: { 9: `0x${"00".repeat(32)}` } });
    expect((await check(client, [epochOf(9).payout])).refused[0]?.explanation.text).toBe(REVERT_TEXT.InvalidProof);
  });

  test("a payout without a proof says why it can't be claimed", async () => {
    const { refused } = await check(network().client, [{ ...epochOf(1).payout, proof: null }]);
    expect(refused[0]?.explanation.text).toBe("Azara doesn't have the ledger of this epoch.");
  });

  test("each claim that would fail is told apart, and the others stay ready", async () => {
    const { client } = network({ refusals: { 1: "AlreadyClaimed", 3: "TransferFailed", 4: "WrongStatus" } });
    const payouts = [1, 2, 3, 4].map((id) => epochOf(id).payout);
    const { ready, claimed, refused } = await check(client, payouts);
    expect(ready.map(({ epochId }) => epochId)).toEqual([2]);
    expect(claimed.map(({ epochId }) => epochId)).toEqual([1]);
    expect(refused.map(({ payout, explanation }) => [payout.epochId, explanation])).toEqual([
      [3, { text: REVERT_TEXT.TransferFailed, action: "claim-to" }],
      [4, { text: REVERT_TEXT.WrongStatus }],
    ]);
  });

  test("a token that refuses is named, and nothing sounds as if somebody had sent a transaction", async () => {
    const { client } = network({
      refusals: {
        1: "0x",
        2: encodeErrorResult({ abi: parseAbi(["error Error(string reason)"]), errorName: "Error", args: ["frozen"] }),
        3: encodeErrorResult({ abi: parseAbi(["error AddressFrozen()"]) }),
      },
    });
    const { ready, refused } = await check(client, [1, 2, 3].map((id) => ({ ...epochOf(id).payout, asset: USDG })));
    expect(ready).toEqual([]);
    const explanation = { text: "The payout asset refuses this transfer right now. You can try again until claims end." };
    expect(refused.map((refusal) => refusal.explanation)).toEqual(Array(3).fill(explanation));
  });

  test("ETH refuses nobody, so without a reason it was the receiving address", async () => {
    const { refused } = await check(network({ refusals: { 1: "0x" } }).client, [epochOf(1).payout]);
    expect(refused[0]?.explanation).toEqual({ text: REVERT_TEXT.TransferFailed, action: "claim-to" });
  });

  test("a network that doesn't answer is an error, never an empty list", async () => {
    const { client } = network({ answer: () => { throw new Error("fetch failed"); } });
    await expect(check(client, [epochOf(1).payout])).rejects.toThrow();
  });
});

describe("transactions", () => {
  const claims = Array.from({ length: 85 }, (_, index) => ({ ...epochOf(1).payout, epochId: index + 1, proof: [] }));

  test("hold at most 40 claims each, and none is lost or doubled", () => {
    const batches = batchesOf(claims);
    expect(batches.map((batch) => batch.length)).toEqual([40, 40, 5]);
    expect(batches.flat()).toEqual(claims);
    expect(batchesOf([])).toEqual([]);
  });

  test("pay the account, whoever sends them", () => {
    const { client } = network();
    const { payout } = epochOf(7);
    const { to, args: [calls] } = claimAll(client, ACCOUNT, [{ ...payout, proof: payout.proof ?? [] }]);
    expect(to).toBe(MULTICALL);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.target).toBe(DISTRIBUTOR);
    const { functionName, args } = decodeFunctionData({ abi: distributorAbi, data: calls[0]?.callData ?? "0x" });
    expect(functionName).toBe("claim");
    expect([args[0], String(args[1]).toLowerCase(), ...args.slice(2)]).toEqual([7n, ACCOUNT, 5n, payout.proof]);
  });

  test("to another address go to the distributor itself, because only the recipient may send them", () => {
    const { payout } = epochOf(7);
    const call = claimTo({ ...payout, proof: payout.proof ?? [] }, OTHER);
    expect(call.to).toBe(DISTRIBUTOR);
    expect(decodeFunctionData({ abi: distributorAbi, data: encodeFunctionData(call) })).toEqual({
      functionName: "claimTo", args: [7n, 5n, payout.proof, OTHER],
    });
  });

  test("cost what the network charges for all of them together", async () => {
    // Three transactions of 100,000 gas at 100 wei.
    expect(await costOf(network().client, OTHER, ACCOUNT, claims)).toBe(30_000_000n);
  });
});

describe("a receipt", () => {
  const log = (address: Address, epochId: bigint, account: Address) => ({
    address, blockHash: null, blockNumber: null, logIndex: null, transactionHash: null, transactionIndex: null, removed: false,
    topics: encodeEventTopics({ abi: distributorAbi, eventName: "Claimed", args: { epochId, account } }) as [Hex, ...Hex[]],
    data: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [account, 5n]),
  });

  test("names what was really paid to this account, and nothing else", () => {
    const logs = [log(DISTRIBUTOR, 1n, ACCOUNT), log(DISTRIBUTOR, 2n, OTHER), log(STRANGER, 1n, ACCOUNT), { ...log(DISTRIBUTOR, 3n, ACCOUNT), topics: [] as [] }];
    const paid = claimedIn({ logs: logs as never }, ACCOUNT);
    expect([1, 2, 3].map((id) => paid.has(payoutKey(epochOf(id).payout)))).toEqual([true, false, false]);
  });

  test("without events means that nothing was claimed", () => {
    expect(claimedIn({ logs: [] }, ACCOUNT).size).toBe(0);
  });
});
