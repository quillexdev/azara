// Gives the test wallets what a run costs. The Treasury pays once, and the first wallet shares it
// out. What is left stays in the wallets, so the next run costs less.
import { chainById } from "@azara/chain/clients";
import type { ChainConfig } from "@azara/chain/config";
import type { Database } from "@azara/db";
import type { Address } from "@azara/protocol";
import type { Logger } from "@azara/shared";
import { encodeFunctionData, parseAbi } from "viem";
import type { LocalAccount, PublicClient } from "viem";
import type { Operators } from "../context.ts";
import { readGasPrices } from "../gas.ts";
import { withTreasury } from "../treasury.ts";
import { present } from "./check.ts";
import type { Wallet } from "./wallets.ts";

/**
 * Gas for everything that one wallet does in the longest suite, and for what a node wants to see
 * before it accepts a transaction, which is more than twice the price of it.
 */
const ISSUER_GAS = 25_000_000n;
const WALLET_GAS = 2_500_000n;

const shareAbi = parseAbi([
  "struct Payment { address target; bool allowFailure; uint256 value; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3Value(Payment[] payments) payable returns (Result[])",
]);

export type FundOptions = {
  account: LocalAccount;
  operators: Operators;
  config: ChainConfig;
  client: PublicClient;
  database: Database;
  maxFee: bigint;
  log: Logger;
  signal: AbortSignal;
};

/** Fills up every wallet that has less than half of what it may need. */
export async function fundWallets(options: FundOptions, wallets: readonly Wallet[], issuers: readonly Wallet[]): Promise<void> {
  const { client, config } = options;
  const { price } = await readGasPrices(client);
  const balances = await Promise.all(wallets.map(({ address }) => client.getBalance({ address })));
  const missing = wallets.map((wallet, i) => {
    const need = (issuers.includes(wallet) ? ISSUER_GAS : WALLET_GAS) * price;
    const balance = balances[i] ?? 0n;
    return { wallet, value: balance * 2n < need ? need - balance : 0n };
  });
  const [first, ...others] = missing;
  const bank = present(first, "there are no test wallets");
  const payments = others.filter(({ value }) => value > 0n);
  const shared = payments.reduce((sum, { value }) => sum + value, 0n);
  if (bank.value + shared === 0n) return;

  await withTreasury({ ...options, wallets: [bank.wallet.address] }, (treasury) =>
    treasury.send({ purpose: `test-wallets:${Date.now()}`, to: bank.wallet.address, data: "0x", value: bank.value + shared }),
  );
  if (shared === 0n) return;
  const multicall = present(chainById(config.chainId).contracts?.multicall3, "this chain has no Multicall3").address as Address;
  const data = encodeFunctionData({
    abi: shareAbi, functionName: "aggregate3Value",
    args: [payments.map(({ wallet, value }) => ({ target: wallet.address, allowFailure: false, value, callData: "0x" as const }))],
  });
  await bank.wallet.send({ to: multicall, data, value: shared });
}
