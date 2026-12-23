import "@/test/settings.ts";
import { distributorAbi } from "@azara/protocol/abi";
import type { Hex } from "@azara/protocol";
import { createPublicClient, custom, encodeErrorResult, encodeFunctionData, UserRejectedRequestError } from "viem";
import { describe, expect, test, vi } from "vitest";
import { chain } from "./chain.ts";
import type { ChainClient } from "./chain.ts";
import { WALLET_TEXT, WalletError } from "./errors.ts";
import { runTransaction } from "./transaction.ts";
import type { AnyCall, TransactionState } from "./transaction.ts";

const ACCOUNT = "0x52fa8a7bd1c4e0f1a2b3c4d5e6f708192a3b91c4";
const DISTRIBUTOR = "0x0a11ce0000000000000000000000000000000001";
const HASH: Hex = `0x${"11".repeat(32)}`;
const OTHER_HASH: Hex = `0x${"22".repeat(32)}`;
const BLOCK_HASH: Hex = `0x${"33".repeat(32)}`;

const claim = {
  to: DISTRIBUTOR, abi: distributorAbi, functionName: "claim", args: [3n, ACCOUNT, 5n, []],
} as const satisfies AnyCall;

type Answer = (params: readonly unknown[]) => unknown;

/** The network as a table of answers. A method that isn't listed answers like a healthy node. */
function network(answers: Record<string, Answer> = {}): ChainClient {
  const healthy: Record<string, Answer> = {
    eth_getBalance: () => "0xde0b6b3a7640000", // 1 ETH
    eth_getCode: () => "0x",
    eth_call: () => "0x",
    eth_estimateGas: () => "0x186a0", // 100,000
    eth_getBlockByNumber: () => ({ baseFeePerGas: "0x3b9aca00", number: "0x10", hash: BLOCK_HASH, transactions: [] }),
    eth_maxPriorityFeePerGas: () => "0x0",
    eth_gasPrice: () => "0x3b9aca00",
    eth_blockNumber: () => "0x10",
    eth_getTransactionByHash: () => transaction(HASH),
    eth_getTransactionReceipt: ([hash]) => receipt(hash as Hex, "0x1"),
  };
  return createPublicClient({
    chain,
    pollingInterval: 5,
    transport: custom(
      {
        request: ({ method, params = [] }: { method: string; params?: readonly unknown[] }) => {
          const reply = answers[method] ?? healthy[method];
          if (reply === undefined) return Promise.reject(new Error(`unexpected ${method}`));
          return Promise.resolve().then(() => reply(params));
        },
      },
      { retryCount: 0 },
    ),
  });
}

const transaction = (hash: Hex) => ({
  hash, nonce: "0x1", from: ACCOUNT, to: DISTRIBUTOR, input: "0x", value: "0x0", blockHash: BLOCK_HASH,
  blockNumber: "0x10", transactionIndex: "0x0", type: "0x2", gas: "0x1", chainId: "0xb626",
});
const receipt = (transactionHash: Hex, status: Hex) => ({
  transactionHash, status, blockHash: BLOCK_HASH, blockNumber: "0x10", transactionIndex: "0x0", from: ACCOUNT,
  to: DISTRIBUTOR, gasUsed: "0x1", cumulativeGasUsed: "0x1", effectiveGasPrice: "0x1", logs: [], type: "0x2",
});

/** What a node answers when a contract reverts with one of its errors. */
function revertWith(errorName: "AlreadyClaimed" | "WrongStatus" | "TransferFailed"): never {
  const data = encodeErrorResult({ abi: distributorAbi, errorName });
  throw Object.assign(new Error("execution reverted"), { code: 3, data });
}

async function run(client: ChainClient, options: { call?: AnyCall; send?: () => Promise<Hex>; timeout?: number } = {}) {
  const steps: TransactionState[] = [];
  const send = vi.fn(options.send ?? (() => Promise.resolve(HASH)));
  const outcome = await runTransaction({
    client, account: ACCOUNT, call: options.call ?? claim, send, receiptTimeoutMs: options.timeout ?? 5_000,
    onStep: (step) => steps.push(step),
  }).then(
    (value) => ({ receipt: value, error: null }),
    (error: unknown) => {
      if (error instanceof WalletError) return { receipt: null, error };
      throw error;
    },
  );
  return { ...outcome, steps: steps.map(({ step }) => step), send };
}

test("a transaction is simulated, confirmed in the wallet, sent and awaited", async () => {
  const { receipt: settled, steps, send } = await run(network());
  expect(steps).toEqual(["checking", "confirming", "sending", "confirmed"]);
  expect(settled?.transactionHash).toBe(HASH);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    to: DISTRIBUTOR, data: encodeFunctionData(claim), value: 0n, gas: 130_000n,
  });
});

test("a plain transfer carries its value and no data", async () => {
  const { send } = await run(network(), { call: { to: DISTRIBUTOR, value: 7n } });
  expect(send).toHaveBeenCalledWith({ to: DISTRIBUTOR, data: "0x", value: 7n, gas: 130_000n });
});

test("a contract wallet needs no ETH, because whoever signs for it pays for the gas", async () => {
  const { steps } = await run(network({ eth_getBalance: () => "0x0", eth_getCode: () => "0x6080" }));
  expect(steps).toEqual(["checking", "confirming", "sending", "confirmed"]);
});

describe("the wallet isn't asked", () => {
  test("when the contract would refuse, and the reason is named", async () => {
    const { error, steps, send } = await run(network({ eth_call: () => revertWith("AlreadyClaimed") }));
    expect(error?.explanation).toEqual({ text: "This payout was already claimed." });
    expect(error?.hash).toBeNull();
    expect(steps).toEqual(["checking"]);
    expect(send).not.toHaveBeenCalled();
  });

  test("when a rejected transfer could go to another address instead", async () => {
    const { error } = await run(network({ eth_call: () => revertWith("TransferFailed") }));
    expect(error?.explanation.action).toBe("claim-to");
  });

  test("when a contract gives no reason", async () => {
    const refuse = () => {
      throw Object.assign(new Error("execution reverted"), { code: 3 });
    };
    expect((await run(network({ eth_call: refuse }))).error?.message).toBe(WALLET_TEXT.refused);
  });

  test("when the network doesn't answer", async () => {
    const silent = () => {
      throw new Error("fetch failed");
    };
    for (const method of ["eth_getBalance", "eth_call", "eth_estimateGas"]) {
      expect((await run(network({ [method]: silent }))).error?.message).toBe(WALLET_TEXT.networkDown);
    }
  });

  test("when gas can't be paid", async () => {
    // 130,000 gas at 1.2 gwei
    const { error, send } = await run(network({ eth_getBalance: () => "0x1" }));
    expect(error?.message).toBe("You need about 0.000156 ETH for gas.");
    expect(send).not.toHaveBeenCalled();
  });

  test("when the wallet holds less than it should send", async () => {
    const { error } = await run(network(), { call: { to: DISTRIBUTOR, value: 2n * 10n ** 18n } });
    expect(error?.message).toBe("This wallet holds less than the 2 ETH you want to send.");
  });
});

test("a declined request says that nothing was sent", async () => {
  const send = () => Promise.reject(new UserRejectedRequestError(new Error("denied")));
  const { error, steps } = await run(network(), { send });
  expect(error?.explanation).toEqual({ text: "You declined the request. Nothing was sent." });
  expect(error?.hash).toBeNull();
  expect(steps).toEqual(["checking", "confirming"]);
});

describe("after sending", () => {
  test("a transaction that fails on chain names the reason, because somebody else was faster", async () => {
    let isMined = false;
    const client = network({
      eth_call: () => (isMined ? revertWith("AlreadyClaimed") : "0x"),
      eth_getTransactionReceipt: () => {
        isMined = true;
        return receipt(HASH, "0x0");
      },
    });
    const { error, steps } = await run(client);
    expect(error?.message).toBe("This payout was already claimed.");
    expect(error?.hash).toBe(HASH);
    expect(steps).not.toContain("confirmed");
  });

  test("a failure without a reason is still a failure", async () => {
    const { error } = await run(network({ eth_getTransactionReceipt: () => receipt(HASH, "0x0") }));
    expect(error?.message).toBe(WALLET_TEXT.failedOnChain);
  });

  test("a node that stumbles in between doesn't make it look lost", async () => {
    let calls = 0;
    const client = network({
      eth_getTransactionReceipt: () => {
        calls += 1;
        if (calls < 3) throw new Error("fetch failed");
        return receipt(HASH, "0x1");
      },
    });
    expect((await run(client)).receipt?.transactionHash).toBe(HASH);
  });

  test("a transaction that never lands keeps its hash, so it can be looked up", async () => {
    const client = network({ eth_getTransactionReceipt: () => null });
    const { error } = await run(client, { timeout: 200 });
    expect(error?.message).toBe(WALLET_TEXT.notConfirmedYet);
    expect(error?.hash).toBe(HASH);
  });

  test("a replaced transaction isn't taken for the original", async () => {
    let block = 0x10;
    const client = network({
      eth_blockNumber: () => `0x${(block += 1).toString(16)}`,
      eth_getTransactionByHash: ([hash]) =>
        hash === HASH ? { ...transaction(HASH), blockNumber: null, blockHash: null } : transaction(OTHER_HASH),
      eth_getTransactionReceipt: ([hash]) => (hash === HASH ? null : receipt(OTHER_HASH, "0x1")),
      eth_getBlockByNumber: () => ({
        baseFeePerGas: "0x3b9aca00", number: "0x11", hash: BLOCK_HASH,
        transactions: [{ ...transaction(OTHER_HASH), to: ACCOUNT, input: "0x01" }],
      }),
    });
    const { error } = await run(client);
    expect(error?.message).toBe(WALLET_TEXT.replaced);
    expect(error?.hash).toBe(OTHER_HASH);
  });
});
