// The test wallets of an environment. Each one sends its transactions one after the other, so
// scenarios that run at the same time can share them.
import { revertName } from "@azara/chain/tx";
import type { Address, Hex } from "@azara/protocol";
import { pause } from "@azara/shared";
import { keccak256 } from "viem";
import type { Block, LocalAccount, PublicClient, TransactionReceipt } from "viem";
import { lowercase } from "../context.ts";
import { present } from "./check.ts";

const ATTEMPTS = 6;
const GAS_MARGIN_PERCENT = 130n;
/** After this long without a receipt, the same bytes are sent once more. */
const SEND_AGAIN_MS = 15_000;
const TIMES_SENT = 8;

export type Call = {
  to: Address | null;
  data?: Hex;
  value?: bigint;
  /** How much gas to allow. The RPC estimates it when this is left out. */
  gas?: bigint;
};

/** What everybody in a run shares who works with the chain. */
export type Link = {
  chainId: number;
  client: PublicClient;
  signal: AbortSignal;
  /** The pause between two looks for a receipt. */
  pollMs: number;
  /** The newest block that anybody here has seen. A server of the RPC that doesn't know it yet is behind. */
  height: bigint;
};

/** Reads once more when an RPC fails or is behind. A call that the contract refuses fails at once. */
export async function patiently<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      if (attempt === ATTEMPTS || revertName(error) !== null) throw error;
      await pause(attempt * 500, signal);
    }
  }
}

/** The newest block. Throws when the server that answers is behind what is known already. */
export async function newestBlock(link: Link): Promise<Block<bigint, false, "latest">> {
  const block = await link.client.getBlock();
  if (block.number < link.height) throw new Error(`the RPC is at block ${block.number}, and block ${link.height} exists`);
  link.height = block.number;
  return block;
}

/** Reads something in the newest state that anybody here has seen. */
export function readNow<T>(link: Link, read: (blockNumber: bigint) => Promise<T>): Promise<T> {
  return patiently(link.signal, async () => await read((await newestBlock(link)).number));
}

export class Wallet {
  readonly account: LocalAccount;
  readonly address: Address;
  readonly #link: Link;
  #last: Promise<unknown> = Promise.resolve();
  #nextNonce = 0;

  constructor(account: LocalAccount, link: Link) {
    this.account = account;
    this.address = lowercase(account.address);
    this.#link = link;
  }

  /**
   * Sends a transaction and waits for its receipt. Throws when it fails, and sends nothing that
   * would. The signed transaction goes out once `beforeSending` is done, which saves seconds when
   * the moment matters. `onSent` gets the hash as soon as the RPC has taken it.
   */
  send(call: Call, beforeSending?: () => Promise<void>, onSent?: (hash: Hex) => void): Promise<TransactionReceipt> {
    const turn = this.#last.then(() => this.#sendNow(call, beforeSending, onSent));
    this.#last = turn.catch(() => undefined);
    return turn;
  }

  /** Creates a contract and returns its address. */
  async deploy(data: Hex): Promise<Address> {
    const { contractAddress } = await this.send({ to: null, data });
    return lowercase(present(contractAddress, "the transaction created no contract"));
  }

  async #sendNow(
    { to, data = "0x", value = 0n, gas: allowed }: Call, beforeSending?: () => Promise<void>, onSent?: (hash: Hex) => void,
  ): Promise<TransactionReceipt> {
    const link = this.#link;
    const { client, chainId, signal } = link;
    const target = to === null ? {} : { to };
    const { address } = this;
    const estimate = async (blockNumber: bigint) =>
      ((await client.estimateGas({ account: address, data, value, blockNumber, ...target })) * GAS_MARGIN_PERCENT) / 100n;
    const { gas, count, baseFee } = await patiently(signal, async () => {
      // Everything is read at one block, so that an RPC with several servers can't mix two states.
      const { number: blockNumber, baseFeePerGas } = await newestBlock(link);
      const [limit, transactions] = await Promise.all([allowed ?? estimate(blockNumber), client.getTransactionCount({ address, blockNumber })]);
      return { gas: limit, count: transactions, baseFee: baseFeePerGas ?? 0n };
    }).catch((error: unknown) => {
      const reason = revertName(error);
      throw reason === null ? error : new Error(`a call to ${to ?? "a new contract"} would fail: ${reason}`);
    });
    const nonce = Math.max(count, this.#nextNonce);
    const raw = await this.account.signTransaction({
      type: "eip1559", chainId, nonce, gas, maxFeePerGas: baseFee * 2n, maxPriorityFeePerGas: 0n, data, value, ...target,
    });
    await beforeSending?.();
    const receipt = await this.#broadcast(raw, onSent);
    this.#nextNonce = nonce + 1;
    if (receipt.blockNumber > link.height) link.height = receipt.blockNumber;
    if (receipt.status !== "success") throw new Error(`transaction ${receipt.transactionHash} reverted`);
    return receipt;
  }

  async #broadcast(raw: Hex, onSent?: (hash: Hex) => void): Promise<TransactionReceipt> {
    const { client, signal, pollMs } = this.#link;
    const hash = keccak256(raw);
    for (let time = 1; time <= TIMES_SENT; time++) {
      // An error can also mean that these bytes have arrived before. The receipt decides.
      const problem = await client.sendRawTransaction({ serializedTransaction: raw }).then(() => null, (error: unknown) => error);
      if (problem === null) onSent?.(hash);
      const deadline = Date.now() + SEND_AGAIN_MS;
      while (Date.now() < deadline) {
        await pause(pollMs, signal);
        signal.throwIfAborted();
        const receipt = await client.getTransactionReceipt({ hash }).catch(() => null);
        if (receipt !== null) return receipt;
      }
      if (problem !== null) throw problem as Error;
    }
    throw new Error(`transaction ${hash} was never mined`);
  }
}
