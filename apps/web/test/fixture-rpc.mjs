// Only for checks on the workbench: this RPC makes up its answers. Nothing bundles or deploys it.
//
// It knows as much of the chain as the pages read directly, and it pretends to mine whatever the test
// wallet sends. fixture-changes.mjs has what that changes. The contracts themselves are tested on a
// real private chain.
import { ZERO_ADDRESS } from "@azara/protocol";
import { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import { decodeFunctionData, encodeFunctionResult, erc20Abi, multicall3Abi, numberToHex } from "viem";
import {
  balanceOf, changeDistributor, createDistributor, logOf, move, nextStartOf, release, Revert, statusOf, viewsOf, withdraw,
} from "./fixture-changes.mjs";
import { blockAt, CHAIN_ID, ETH, FACTORY, hash, MULTISIG, OPERATORS, REJECTING, TOKENS } from "./fixture-world.mjs";

const MULTICALL = "0xca11bde05977b3631167028862be2a173976ca11";
const GWEI = 10n ** 9n;
const ZEROS = `0x${"0".repeat(64)}`;
/** What the contract answers for a number that no epoch has. */
const NO_EPOCH = { root: ZEROS, dataHash: ZEROS, policyHash: ZEROS, total: 0, claimed: 0, periodStart: 0, periodEnd: 0, proposedAt: 0 };

/** The transactions that were sent since the server started, by their hash. The receipt is null until they are mined. */
const sent = new Map();

function readDistributor({ of, epochs }, functionName, args) {
  const epoch = epochs.find(({ summary }) => summary.id === Number(args[0] ?? 0n));
  switch (functionName) {
    case "epoch": {
      const detail = epoch?.detail ?? NO_EPOCH;
      return {
        root: detail.root, dataHash: detail.dataHash, policyHash: detail.policyHash, total: BigInt(detail.total), claimed: BigInt(detail.claimed),
        periodStart: BigInt(detail.periodStart), periodEnd: BigInt(detail.periodEnd), proposedAt: BigInt(detail.proposedAt),
        claimableAt: BigInt(detail.claimableAt ?? 0), expiresAt: BigInt(detail.expiresAt ?? 0), stored: statusOf(epoch),
      };
    }
    case "statusOf":
      return statusOf(epoch);
    case "hasClaimed":
      return (epoch?.payouts.find(({ account }) => account === args[1])?.claim ?? null) !== null;
    case "epochCount":
      return BigInt(of.epochCount);
    case "nextPeriodStart":
      return BigInt(nextStartOf(of));
    case "available":
      return BigInt(of.totals.available);
    case "asset":
      return of.asset.address;
    case "publisher":
    case "attester":
      return of.operators[functionName];
    case "pendingOwner":
      return of.pendingOwner ?? ZERO_ADDRESS;
    case "pendingRoles":
      return [of.pendingOperators?.publisher ?? ZERO_ADDRESS, of.pendingOperators?.attester ?? ZERO_ADDRESS, BigInt(of.pendingOperators?.effectiveAt ?? 0)];
    case "pendingPolicy":
      return [of.pendingPolicy?.policyHash ?? ZEROS, BigInt(of.pendingPolicy?.effectiveAt ?? 0)];
    default:
      return typeof of[functionName] === "number" ? BigInt(of[functionName]) : of[functionName];
  }
}

const isView = (abi, name) => abi.some((item) => item.type === "function" && item.name === name && ["view", "pure"].includes(item.stateMutability));

/** The contract at an address: its interface, and what each function answers and changes. */
function contractAt(world, at) {
  if (at === FACTORY) {
    const answers = {
      isDistributor: ([account]) => world.entries.some(({ of }) => of.address === account),
      isSplitter: ([account]) => world.entries.some(({ of }) => of.splitters.some(({ address }) => address === account)),
      publisher: () => OPERATORS.publisher,
      attester: () => OPERATORS.attester,
    };
    return {
      abi: factoryAbi,
      run: (name, args, from) => (name.startsWith("createDistributor") ? createDistributor(world, args, from) : { result: answers[name]?.(args) }),
    };
  }
  const entry = world.entries.find(({ of }) => of.address === at);
  if (entry !== undefined) {
    return {
      abi: distributorAbi,
      run: (name, args, from) =>
        isView(distributorAbi, name) ? { result: readDistributor(entry, name, args) } : { apply: changeDistributor(world, entry, name, args, from) },
    };
  }
  const token = TOKENS.find(({ address }) => address === at);
  if (token !== undefined) {
    const answers = {
      symbol: () => ({ result: token.symbol }),
      decimals: () => ({ result: token.decimals }),
      balanceOf: ([account]) => ({ result: balanceOf(world, token, account) }),
      transfer: ([to, amount], from) => ({ result: true, apply: move(world, token, from, to, amount) }),
    };
    return { abi: erc20Abi, run: (name, args, from) => answers[name]?.(args, from) ?? {} };
  }
  for (const { of } of world.entries) {
    const splitter = of.splitters.find(({ address }) => address === at);
    if (splitter === undefined) continue;
    const changes = { release: () => release(world, splitter), withdraw: () => withdraw(world, of, splitter) };
    return {
      abi: splitterAbi,
      run: (name) => (isView(splitterAbi, name) ? { result: viewsOf(world, of, splitter)[name] } : { apply: changes[name]?.() }),
    };
  }
  return null;
}

/** The system writes every address in lowercase, and viem decodes them with capital letters. */
function lower(value) {
  if (typeof value === "string") return value.toLowerCase();
  if (Array.isArray(value)) return value.map(lower);
  return typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([name, part]) => [name, lower(part)])) : value;
}

/** What a call answers. One that changes something also has `apply`, which does it and returns the events. */
function run(world, { from = ZERO_ADDRESS, to, data = "0x", value = "0x0" }) {
  const at = to.toLowerCase();
  if (at === MULTICALL) return runAll(world, data);
  if (data === "0x") return { result: "0x", apply: move(world, ETH, from.toLowerCase(), at, BigInt(value)) };
  const contract = contractAt(world, at);
  if (contract === null) return { result: "0x" };
  const { functionName, args = [] } = decodeFunctionData({ abi: contract.abi, data });
  const { result, apply } = contract.run(functionName, lower(args), from.toLowerCase());
  if (result === undefined && apply === undefined) throw new Error(`the fixture doesn't know ${functionName}`);
  return { result: encodeFunctionResult({ abi: contract.abi, functionName, result }), apply };
}

function runAll(world, data) {
  const { functionName, args } = decodeFunctionData({ abi: multicall3Abi, data });
  const encode = (result) => encodeFunctionResult({ abi: multicall3Abi, functionName, result });
  if (functionName === "getEthBalance") return { result: encode(balanceOf(world, ETH, args[0].toLowerCase())) };
  const calls = args[0].map(({ target, callData, allowFailure }) => {
    try {
      return { success: true, ...run(world, { from: MULTICALL, to: target, data: callData }) };
    } catch (error) {
      if (!allowFailure) throw error;
      return { success: false, result: error.data ?? "0x" };
    }
  });
  return {
    result: encode(calls.map(({ success, result }) => ({ success, returnData: result }))),
    apply: (txHash) => calls.flatMap(({ apply }) => apply?.(txHash) ?? []),
  };
}

const latest = () => numberToHex(blockAt(Math.floor(Date.now() / 1_000)));

/** Without events, the transaction has failed. */
function receiptOf(transactionHash, { from, to }, logs) {
  const position = { blockNumber: latest(), blockHash: hash("block"), transactionHash, transactionIndex: "0x0" };
  return {
    ...position, from, to, contractAddress: null, status: logs === null ? "0x0" : "0x1", type: "0x2", gasUsed: "0x15f90", cumulativeGasUsed: "0x15f90",
    effectiveGasPrice: numberToHex(GWEI), logsBloom: `0x${"0".repeat(512)}`,
    logs: (logs ?? []).map((log, index) => ({ ...log, ...position, logIndex: numberToHex(index), removed: false })),
  };
}

/** Mined after `delay` milliseconds. By then it can fail, although it would have worked before. */
function send(world, transaction, delay) {
  const transactionHash = hash(`sent ${sent.size} ${transaction.data}`);
  const mine = () => {
    let logs = null;
    try {
      logs = run(world, transaction).apply?.(transactionHash) ?? [];
    } catch (error) {
      if (!(error instanceof Revert)) throw error;
    }
    sent.set(transactionHash, { transaction, receipt: receiptOf(transactionHash, transaction, logs) });
  };
  sent.set(transactionHash, { transaction, receipt: null });
  if (delay > 0) setTimeout(mine, delay);
  else mine();
  return transactionHash;
}

function transactionOf(transactionHash) {
  const known = sent.get(transactionHash);
  if (known === undefined) return null;
  const { transaction: { from, to, data = "0x", value = "0x0" }, receipt } = known;
  return {
    hash: transactionHash, from, to, input: data, value, nonce: "0x1", gas: "0x15f90", type: "0x2",
    blockNumber: receipt?.blockNumber ?? null, blockHash: receipt?.blockHash ?? null,
  };
}

/** The publisher sent it long ago. Its second event says more about the epoch than the contract stores. */
function proposalReceipt(world, transactionHash) {
  const detail = world.entries.flatMap(({ epochs }) => epochs).find((epoch) => epoch.detail.tx.propose === transactionHash)?.detail;
  if (detail === undefined) return null;
  const { distributor, id, periodStart, periodEnd, startBlock, endBlock, recipients, policyHash, dataUri } = detail;
  const log = logOf(distributor, distributorAbi, "EpochContext", {
    epochId: BigInt(id), periodStart: BigInt(periodStart), periodEnd: BigInt(periodEnd), startBlock: BigInt(startBlock), endBlock: BigInt(endBlock),
    recipients, policyHash, dataURI: dataUri,
  });
  return receiptOf(transactionHash, { from: OPERATORS.publisher, to: distributor }, [log]);
}

function answer({ method, params = [], delay = 0 }, world) {
  switch (method) {
    case "eth_chainId":
      return numberToHex(CHAIN_ID);
    case "eth_blockNumber":
      return latest();
    case "eth_getBlockByNumber":
      return {
        number: latest(), hash: hash("block"), baseFeePerGas: numberToHex(GWEI / 10n), timestamp: numberToHex(Math.floor(Date.now() / 1_000)), transactions: [],
      };
    case "eth_getBalance":
      return numberToHex(balanceOf(world, ETH, params[0].toLowerCase()));
    case "eth_getCode": {
      const at = params[0].toLowerCase();
      return [MULTICALL, MULTISIG, REJECTING].includes(at) || contractAt(world, at) !== null ? "0x6080" : "0x";
    }
    case "eth_gasPrice":
      return numberToHex(GWEI / 10n);
    case "eth_maxPriorityFeePerGas":
      return "0x0";
    case "eth_estimateGas":
      return "0x15f90";
    case "eth_call":
      return run(world, params[0]).result;
    case "eth_sendTransaction":
      return send(world, params[0], delay);
    case "eth_getTransactionByHash":
      return transactionOf(params[0]);
    case "eth_getTransactionReceipt":
      return sent.get(params[0])?.receipt ?? proposalReceipt(world, params[0]);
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
