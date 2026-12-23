// Sends one transaction and tells every step on the way: simulate, confirm in the wallet, wait for
// the receipt. It knows neither React nor wagmi, so its tests can play the network and the wallet.
// Pages use it through lib/use-transaction.ts. See docs/08 section 14.
import type { Address, Hex } from "@azara/protocol";
import { encodeFunctionData } from "viem";
import type {
  Abi, ContractFunctionArgs, ContractFunctionName, ReplacementReturnType, TransactionReceipt,
} from "viem";
import type { ChainClient } from "./chain.ts";
import { explainWallet, gasText, notEnoughText, WALLET_TEXT, WalletError } from "./errors.ts";
import type { Explanation } from "./errors.ts";
import { amountText } from "./format.ts";
import { explainRevert } from "./revert-text.ts";
import type { RevertName } from "./revert-text.ts";
import { findRevert } from "./revert.ts";

export type TransactionState =
  | { step: "idle" | "checking" | "confirming" }
  | { step: "sending" | "confirmed"; hash: Hex }
  /** With a hash, the transaction has left the wallet. */
  | { step: "failed"; hash: Hex | null; explanation: Explanation };

type Writes = "nonpayable" | "payable";

export type ContractCall<TAbi extends Abi, TName extends ContractFunctionName<TAbi, Writes>> = {
  to: Address;
  abi: TAbi;
  functionName: TName;
  args: ContractFunctionArgs<TAbi, Writes, TName>;
  value?: bigint;
};

/** Sends ETH and calls nothing. */
export type Transfer = { to: Address; value: bigint };

export type AnyCall =
  | Transfer
  /** Any ContractCall. Its arguments have been checked against the ABI where it was written. */
  | { to: Address; abi: Abi; functionName: string; args: unknown; value?: bigint };

/** Better words for a contract error than the usual ones, where a call means something special by it. */
export type RevertTexts = Partial<Record<RevertName, string>>;

export type Outgoing = { to: Address; data: Hex; value: bigint; gas: bigint };

type Options = {
  client: ChainClient;
  account: Address;
  call: AnyCall;
  texts?: RevertTexts | undefined;
  /** Hands the transaction to the wallet. Returns its hash once the person has confirmed. */
  send: (transaction: Outgoing) => Promise<Hex>;
  onStep: (state: TransactionState) => void;
  receiptTimeoutMs?: number;
};

const GAS_MARGIN_PERCENT = 130n;
const ETH_DECIMALS = 18;
const RECEIPT_TIMEOUT_MS = 120_000;
const RETRY_MS = 1_000;

/** Resolves once the transaction has worked. Everything else is a WalletError. */
export async function runTransaction({
  client, account, call, texts, send, onStep, receiptTimeoutMs = RECEIPT_TIMEOUT_MS,
}: Options): Promise<TransactionReceipt> {
  onStep({ step: "checking" });
  const request = { account, ...encode(call) };
  const gas = await simulate(client, request).catch((error: unknown) => {
    throw error instanceof WalletError ? error : new WalletError(explainCall(error, texts), null, { cause: error });
  });

  onStep({ step: "confirming" });
  const sent = await send({ to: request.to, data: request.data, value: request.value, gas }).catch((error: unknown) => {
    throw new WalletError(explainWallet(error), null, { cause: error });
  });

  onStep({ step: "sending", hash: sent });
  const receipt = await waitForReceipt(client, sent, receiptTimeoutMs);
  const hash = receipt.transactionHash;
  if (receipt.status === "reverted") {
    throw new WalletError(await explainFailure(client, { ...request, blockNumber: receipt.blockNumber }, texts), hash);
  }
  onStep({ step: "confirmed", hash });
  return receipt;
}

type Request = { account: Address; to: Address; data: Hex; value: bigint };

function encode(call: AnyCall): Omit<Request, "account"> {
  const { to, value = 0n } = call;
  if (!("abi" in call)) return { to, value, data: "0x" };
  const { abi, functionName, args } = call;
  return { to, value, data: encodeFunctionData({ abi, functionName, args: args as readonly unknown[] }) };
}

/** Returns how much gas to offer. Fails when the transaction would fail, or can't be paid for. */
async function simulate(client: ChainClient, request: Request): Promise<bigint> {
  const balance = await client.getBalance({ address: request.account });
  if (balance < request.value) {
    throw new WalletError({ text: notEnoughText(amountText(request.value, ETH_DECIMALS).short) });
  }
  // The call comes before the estimate, because that is where nodes tell the reason of a revert.
  await client.call(request);
  const [estimate, { maxFeePerGas }] = await Promise.all([client.estimateGas(request), client.estimateFeesPerGas()]);
  const gas = (estimate * GAS_MARGIN_PERCENT) / 100n;
  const cost = gas * maxFeePerGas;
  // Somebody else can pay for the gas of a wallet with code, and a contract that rejects ETH never has any.
  if (balance < request.value + cost && (await client.getCode({ address: request.account })) === undefined) {
    throw new WalletError({ text: gasText(amountText(cost, ETH_DECIMALS).short) });
  }
  return gas;
}

function explainCall(error: unknown, texts: RevertTexts | undefined): Explanation {
  const revert = findRevert(error);
  return revert === null ? { text: WALLET_TEXT.networkDown } : explainRevert(revert.name, texts);
}

/** The reason why a transaction failed on chain, found by repeating it at the end of its block. */
async function explainFailure(
  client: ChainClient,
  request: Request & { blockNumber: bigint },
  texts: RevertTexts | undefined,
): Promise<Explanation> {
  const revert = await client.call(request).then(() => null, findRevert);
  const name = revert?.name ?? null;
  return name === null ? { text: WALLET_TEXT.failedOnChain } : explainRevert(name, texts);
}

/** A node that fails in between must not make a transaction look lost, so it is asked until time is up. */
async function waitForReceipt(client: ChainClient, hash: Hex, timeoutMs: number): Promise<TransactionReceipt> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const replacements: ReplacementReturnType[] = [];
    try {
      const receipt = await client.waitForTransactionReceipt({
        hash,
        timeout: Math.max(1, deadline - Date.now()),
        onReplaced: (replacement) => replacements.push(replacement),
      });
      // The same transaction with a higher fee is still the same transaction.
      const other = replacements.find(({ reason }) => reason !== "repriced");
      if (other === undefined) return receipt;
      throw new WalletError({ text: WALLET_TEXT.replaced }, other.transaction.hash);
    } catch (error) {
      if (error instanceof WalletError) throw error;
      if (Date.now() + RETRY_MS >= deadline) {
        throw new WalletError({ text: WALLET_TEXT.notConfirmedYet }, hash, { cause: error });
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
}
