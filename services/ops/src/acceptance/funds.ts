// Gives the test wallets what a run costs. The Treasury pays once, and the first wallet shares it
// out. What is left stays in the wallets, so the next run costs less.
import { chainById } from "@azara/chain/clients";
import type { ChainConfig } from "@azara/chain/config";
import type { Database } from "@azara/db";
import type { Logger } from "@azara/shared";
import { encodeFunctionData, parseAbi } from "viem";
import type { LocalAccount, PublicClient } from "viem";
import type { Operators } from "../context.ts";
import { priceOf, readGasPrices } from "../gas.ts";
import { withTreasury } from "../treasury.ts";
import { present } from "./check.ts";
import { HOLDER_POOL, POOL } from "./distributors.ts";
import type { Wallet } from "./wallets.ts";

/**
 * What one wallet may need for a run of the longest suite. On the private chain, an issuer needed 15
 * million gas, the first wallet 4 million, and any other 1 million. That is more than they used,
 * because a node only accepts a transaction from somebody who could pay for it more than twice.
 */
const ISSUER_USAGE = { gas: 20_000_000n, bytes: 20_000n };
const WALLET_USAGE = { gas: 2_000_000n, bytes: 4_000n };
/** What one issuer may have to pay into its distributors. */
const ISSUER_POOLS = HOLDER_POOL + 20n * POOL;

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

/**
 * Fills up every wallet to what a whole run may need. The first `payers` of them create contracts and
 * pay into them, and the very first one also hands out the money.
 */
export async function fundWallets(options: FundOptions, wallets: readonly Wallet[], payers: number): Promise<void> {
  const { client, config } = options;
  const prices = await readGasPrices(client);
  const missing = await Promise.all(wallets.map(async (wallet, i) => {
    const balance = await client.getBalance({ address: wallet.address });
    return { wallet, balance, value: (i < payers ? priceOf(ISSUER_USAGE, prices) + ISSUER_POOLS : priceOf(WALLET_USAGE, prices)) - balance };
  }));
  const [first, ...others] = missing;
  const bank = present(first, "there are no test wallets");
  const payments = others.filter(({ value }) => value > 0n);
  const shared = payments.reduce((sum, { value }) => sum + value, 0n);
  // A run that was killed may have left more with the first wallet than it needs itself.
  const wanted = bank.value + shared;
  if (wanted > 0n) {
    // One that was killed while its payment was on the way left this same state. Its payment counts, so there is no second one.
    const sent = await client.getTransactionCount({ address: bank.wallet.address });
    const purpose = `test-wallets:${bank.wallet.address}:${sent}:${bank.balance}`;
    await withTreasury({ ...options, wallets: [bank.wallet.address] }, (treasury) =>
      treasury.send({ purpose, to: bank.wallet.address, data: "0x", value: wanted }),
    );
  }
  if (payments.length === 0) return;
  const multicall = present(chainById(config.chainId).contracts?.multicall3, "this chain has no Multicall3").address;
  const data = encodeFunctionData({
    abi: shareAbi, functionName: "aggregate3Value",
    args: [payments.map(({ wallet, value }) => ({ target: wallet.address, allowFailure: false, value, callData: "0x" as const }))],
  });
  await bank.wallet.send({ to: multicall, data, value: shared });
}
