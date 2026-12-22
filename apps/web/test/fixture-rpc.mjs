// Only for checks on the workbench: this RPC makes up its answers. Nothing bundles or deploys it.
//
// It knows as much of the chain as the pages read directly, and it pretends to mine every claim
// that the test wallet sends. The contracts themselves are tested on a real private chain.
import { distributorAbi, EPOCH_STATUSES, factoryAbi } from "@azara/protocol/abi";
import {
  decodeFunctionData, encodeAbiParameters, encodeErrorResult, encodeEventTopics, encodeFunctionResult, multicall3Abi, numberToHex,
} from "viem";
import { blockAt, CHAIN_ID, FACTORY, hash, OPERATORS } from "./fixture-world.mjs";

const MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11";
/** Of every address: 0.25 ETH. */
const BALANCE = 25n * 10n ** 16n;
const GWEI = 10n ** 9n;

class Revert extends Error {
  constructor(errorName, args) {
    super("execution reverted");
    this.code = 3;
    this.data = encodeErrorResult({ abi: distributorAbi, errorName, args });
  }
}

/** Receipts of the transactions that were sent since the server started. */
const receipts = new Map();

function readDistributor({ of, epochs }, functionName, args) {
  const epoch = epochs.find(({ summary }) => summary.id === Number(args?.[0] ?? 0n));
  const statusName = { stale: "Stale", proposed: "Proposed", review: "Review", open: "Open", ended: "Ended", cancelled: "Cancelled", closed: "Closed" };
  const status = epoch === undefined ? 0 : EPOCH_STATUSES.indexOf(statusName[epoch.summary.status]);
  const payoutOf = (account) => epoch?.payouts.find((payout) => payout.account === account.toLowerCase());
  switch (functionName) {
    case "epoch": {
      if (epoch === undefined) break;
      const { detail } = epoch;
      return {
        root: detail.root, dataHash: detail.dataHash, policyHash: detail.policyHash, total: BigInt(detail.total), claimed: BigInt(detail.claimed),
        periodStart: BigInt(detail.periodStart), periodEnd: BigInt(detail.periodEnd), proposedAt: BigInt(detail.proposedAt),
        claimableAt: BigInt(detail.claimableAt ?? 0), expiresAt: BigInt(detail.expiresAt ?? 0), stored: status,
      };
    }
    case "statusOf":
      return status;
    case "hasClaimed":
      return (payoutOf(args[1])?.claim ?? null) !== null;
    case "claim":
    case "claimTo": {
      const payout = functionName === "claim" ? payoutOf(args[1]) : undefined;
      if (epoch?.summary.status !== "open") throw new Revert("WrongStatus", [args[0], status]);
      if ((payout?.claim ?? null) !== null) throw new Revert("AlreadyClaimed");
      return undefined;
    }
    case "epochCount":
      return BigInt(of.epochCount);
    case "available":
      return BigInt(of.totals.available);
    case "publisher":
    case "attester":
      return of.operators[functionName];
    default:
      if (functionName in of && typeof of[functionName] === "string") return of[functionName];
      if (typeof of[functionName] === "number") return BigInt(of[functionName]);
  }
  throw new Error(`the fixture doesn't know ${functionName}`);
}

function call(world, { to, data = "0x" }) {
  const at = to.toLowerCase();
  if (at === MULTICALL) {
    const { functionName, args } = decodeFunctionData({ abi: multicall3Abi, data });
    if (functionName === "getEthBalance") return encodeFunctionResult({ abi: multicall3Abi, functionName, result: BALANCE });
    const result = args[0].map(({ target, callData, allowFailure }) => {
      try {
        return { success: true, returnData: call(world, { to: target, data: callData }) };
      } catch (error) {
        if (!allowFailure) throw error;
        return { success: false, returnData: error.data ?? "0x" };
      }
    });
    return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result });
  }
  if (data === "0x") return "0x";
  if (at === FACTORY) {
    const { functionName, args } = decodeFunctionData({ abi: factoryAbi, data });
    const result = functionName === "isDistributor" ? world.entries.some(({ of }) => of.address === args[0].toLowerCase()) : OPERATORS[functionName];
    return result === undefined ? "0x" : encodeFunctionResult({ abi: factoryAbi, functionName, result });
  }
  const entry = world.entries.find(({ of }) => of.address === at);
  if (entry === undefined) return "0x";
  const { functionName, args } = decodeFunctionData({ abi: distributorAbi, data });
  return encodeFunctionResult({ abi: distributorAbi, functionName, result: readDistributor(entry, functionName, args) });
}

/** The `Claimed` events of a claim, alone or inside a multicall. */
function claimedLogs(world, { to, data }) {
  const at = to.toLowerCase();
  if (at === MULTICALL) {
    const { args } = decodeFunctionData({ abi: multicall3Abi, data });
    return args[0].flatMap(({ target, callData }) => claimedLogs(world, { to: target, data: callData }));
  }
  if (!world.entries.some(({ of }) => of.address === at)) return [];
  const { functionName, args } = decodeFunctionData({ abi: distributorAbi, data });
  if (functionName !== "claim") return [];
  try {
    call(world, { to, data });
  } catch {
    return [];
  }
  const [epochId, account, amount] = args;
  return [{
    address: at, topics: encodeEventTopics({ abi: distributorAbi, eventName: "Claimed", args: { epochId, account } }),
    data: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [account, amount]),
  }];
}

function send(world, transaction, place) {
  const transactionHash = hash(`sent ${receipts.size} ${transaction.data}`);
  const logs = claimedLogs(world, { ...transaction, data: transaction.data ?? "0x" }).map((log, index) => ({
    ...log, ...place, transactionHash, transactionIndex: "0x0", logIndex: numberToHex(index), removed: false,
  }));
  receipts.set(transactionHash, {
    ...place, transactionHash, transactionIndex: "0x0", from: transaction.from, to: transaction.to, contractAddress: null, logs, status: "0x1",
    type: "0x2", gasUsed: "0x15f90", cumulativeGasUsed: "0x15f90", effectiveGasPrice: numberToHex(GWEI), logsBloom: `0x${"0".repeat(512)}`,
  });
  return transactionHash;
}

function answer({ method, params = [] }, world) {
  const number = numberToHex(blockAt(Math.floor(Date.now() / 1_000)));
  const place = { blockNumber: number, blockHash: hash("block") };
  switch (method) {
    case "eth_chainId":
      return numberToHex(CHAIN_ID);
    case "eth_blockNumber":
      return number;
    case "eth_getBlockByNumber":
      return { number, hash: place.blockHash, baseFeePerGas: numberToHex(GWEI / 10n), timestamp: numberToHex(Math.floor(Date.now() / 1_000)), transactions: [] };
    case "eth_getBalance":
      return numberToHex(BALANCE);
    case "eth_gasPrice":
      return numberToHex(GWEI / 10n);
    case "eth_maxPriorityFeePerGas":
      return "0x0";
    case "eth_estimateGas":
      return "0x15f90";
    case "eth_call":
      return call(world, params[0]);
    case "eth_sendTransaction":
      return send(world, params[0], place);
    case "eth_getTransactionByHash":
      return receipts.has(params[0]) ? { ...place, hash: params[0], nonce: "0x1", value: "0x0", gas: "0x15f90", input: "0x", type: "0x2" } : null;
    case "eth_getTransactionReceipt":
      return receipts.get(params[0]) ?? null;
    default:
      throw Object.assign(new Error(`the method ${method} does not exist`), { code: -32601 });
  }
}

/** One request or a batch, as JSON-RPC 2.0 defines them. */
export function answerRpc(body, world) {
  if (Array.isArray(body)) return body.map((request) => answerRpc(request, world));
  const { id } = body;
  try {
    return { jsonrpc: "2.0", id, result: answer(body, world) };
  } catch (error) {
    return { jsonrpc: "2.0", id, error: { code: error.code ?? -32000, message: error.message, ...(error.data ? { data: error.data } : {}) } };
  }
}
