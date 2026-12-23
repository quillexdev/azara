// Sends transactions so that a crash at any moment never sends one twice. The signed
// bytes are stored before they are sent, and only those same bytes are sent again.
// See docs/06 section 9.
import { setTimeout as sleep } from "node:timers/promises";
import { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import type { Address, Hex } from "@azara/protocol";
import {
  BaseError, decodeErrorResult, keccak256, TransactionNotFoundError, TransactionReceiptNotFoundError,
} from "viem";
import type { LocalAccount, PublicClient } from "viem";
import { isFeeTooLow } from "./rpc-errors.ts";

export type TxIntent = {
  /** Unique text that says what this is for, for example `propose:0x…:7:0x…`. */
  purpose: string;
  /** Null creates a contract. `data` is then its creation code with the encoded arguments. */
  to: Address | null;
  data: Hex;
  value?: bigint;
};

export type OutboxTx = {
  id: bigint;
  sender: Address;
  purpose: string;
  to: Address | null;
  data: Hex;
  value: bigint;
  status: "queued" | "sent" | "confirmed" | "failed";
  nonce: number | null;
  hash: Hex | null;
  raw: Hex | null;
  sentAt: Date | null;
  createdAt: Date;
  error: string | null;
};

export type OutboxStore = {
  /**
   * Adds an intent. One that failed before is queued again, and one that another key left
   * unfinished is taken over. Any other stays as it is.
   */
  enqueue(sender: Address, intent: TxIntent): Promise<bigint>;
  /** Everything sent, in the order of the nonces, and then everything queued, oldest first. */
  open(sender: Address): Promise<OutboxTx[]>;
  find(purpose: string): Promise<OutboxTx | null>;
  /** The highest nonce that a mined transaction has used, whether it worked or not. */
  lastNonce(sender: Address): Promise<number | null>;
  /** Mined transactions with this nonce or a higher one, in their order. */
  minedSince(sender: Address, nonce: number): Promise<OutboxTx[]>;
  markQueued(id: bigint): Promise<void>;
  /** Throws when it isn't queued any more, because then another process has sent it. */
  markSent(id: bigint, sent: { nonce: number; hash: Hex; raw: Hex }): Promise<void>;
  markConfirmed(id: bigint, cost: { gasUsed: bigint; feePaid: bigint }): Promise<void>;
  markFailed(id: bigint, error: string): Promise<void>;
  /** For one that was mined and went out again, because its block is gone. Its next receipt counts. */
  markResent(id: bigint): Promise<void>;
};

export type OutboxEvent =
  /**
   * "restored" means that the chain had lost a mined transaction, so it was sent once more.
   */
  | { type: "sent" | "confirmed" | "restored"; purpose: string; hash: Hex }
  /** One has been waiting for its receipt for very long. `refusal` is what the RPC said when it got it the last time, if it didn't take it. */
  | { type: "late"; purpose: string; hash: Hex; refusal: string | null }
  | { type: "failed" | "held"; purpose: string; error: string };

export type OutboxOptions = {
  store: OutboxStore;
  client: PublicClient;
  account: LocalAccount;
  /** The most one transaction may cost, in wei. */
  maxFee: bigint;
  /** How long one round waits for a receipt. */
  receiptWaitMs?: number;
  /** After this long, something other than patience is needed. */
  patienceMs?: number;
  /**
   * Has the last word before a transaction is signed, also when it is signed a second time.
   * A reason stops the transaction for good, null lets it through.
   */
  refuse?: (tx: OutboxTx, nonce: number) => Promise<string | null>;
  onEvent?: (event: OutboxEvent) => void;
};

const GAS_MARGIN_PERCENT = 130n;
const RECEIPT_POLL_MS = 250;
const RECEIPT_WAIT_MS = 20_000;
const PATIENCE_MS = 60_000;

const knownErrors = [...distributorAbi, ...factoryAbi, ...splitterAbi].filter((item) => item.type === "error");

/** The name of the contract error behind a failed call, or null when the call failed for another reason. */
export function revertName(error: unknown): string | null {
  if (!(error instanceof BaseError)) return null;
  const cause = error.walk((inner) => typeof (inner as { data?: unknown } | null)?.data !== "undefined");
  const found = (cause as { data?: Hex | { data?: Hex } | null } | null)?.data;
  // Some servers send `null`, or a sentence about their own trouble. Only bytes can come from a contract.
  const data = typeof found === "object" ? found?.data : found;
  if (typeof data === "string" && /^0x[0-9a-f]{8}/i.test(data)) {
    try {
      return decodeErrorResult({ abi: knownErrors, data }).errorName;
    } catch {
      return `unknown error ${data.slice(0, 10)}`;
    }
  }
  return error.walk((inner) => /revert/i.test(String((inner as Error | null)?.message))) === null ? null : "reverted without a reason";
}

export class Outbox {
  readonly #options: OutboxOptions;
  readonly #patienceMs: number;
  /** When the look at the nonce is due again, and since when the chain is behind. */
  #nextLook = 0;
  #behindSince: number | null = null;
  /** The transaction whose nonce is used, although nobody knows its receipt, and since when. */
  #taken: { hash: Hex; since: number } | null = null;
  /** What the RPC said when it didn't take a transaction the last time. */
  #refusal: { hash: Hex; reason: string } | null = null;

  constructor(options: OutboxOptions) {
    this.#options = options;
    this.#patienceMs = options.patienceMs ?? PATIENCE_MS;
  }

  get sender(): Address {
    return this.#options.account.address.toLowerCase() as Address;
  }

  enqueue(intent: TxIntent): Promise<bigint> {
    return this.#options.store.enqueue(this.sender, intent);
  }

  /** Null when there is none, or when another key left it unfinished, because nobody will send that. */
  async find(purpose: string): Promise<OutboxTx | null> {
    const tx = await this.#options.store.find(purpose);
    return tx === null || tx.sender === this.sender || tx.status === "confirmed" ? tx : null;
  }

  /**
   * Works through everything that is waiting, one transaction at a time. Returns false while
   * one that was sent has no receipt yet, because nothing else can go out before that one.
   */
  async pump(signal?: AbortSignal): Promise<boolean> {
    await this.#restore();
    for (const tx of await this.#options.store.open(this.sender)) {
      signal?.throwIfAborted();
      const sent = tx.status === "sent" ? tx : await this.#send(tx);
      // The next transaction needs the next nonce, so an unsettled one blocks the rest.
      if (sent !== null && !(await this.#settle(sent, signal))) return false;
    }
    return true;
  }

  /**
   * A reorganisation can undo what was mined. The chain then expects an earlier nonce than
   * the next one here, and nothing could go out. The same bytes are still valid, so they are
   * sent again, and may end differently this time. An RPC that is only a little behind looks the
   * same, so that has to last a while.
   */
  async #restore(): Promise<void> {
    const { store, client, account, onEvent } = this.#options;
    if (Date.now() < this.#nextLook) return;
    this.#nextLook = Date.now() + this.#patienceMs / 4;
    const last = await store.lastNonce(this.sender);
    if (last === null) return;
    const next = await client.getTransactionCount({ address: account.address, blockTag: "latest" });
    if (next > last) {
      this.#behindSince = null;
      return;
    }
    this.#behindSince ??= Date.now();
    if (Date.now() - this.#behindSince < this.#patienceMs) return;
    for (const { id, purpose, hash, raw } of await store.minedSince(this.sender, next)) {
      if (hash === null || raw === null) continue;
      await store.markResent(id);
      await this.#broadcast(raw);
      onEvent?.({ type: "restored", purpose, hash });
    }
  }

  /** Signs, stores and sends. Returns null when the transaction would fail or cost too much. */
  async #send(tx: OutboxTx): Promise<OutboxTx | null> {
    const { store, client, account, maxFee, refuse, onEvent } = this.#options;
    const call = { account: account.address, data: tx.data, value: tx.value, ...(tx.to === null ? {} : { to: tx.to }) };
    let gas: bigint;
    try {
      await client.call({ ...call, batch: false });
      gas = ((await client.estimateGas(call)) * GAS_MARGIN_PERCENT) / 100n;
    } catch (error) {
      const reason = revertName(error);
      if (reason === null) throw error; // the RPC failed, not the transaction
      return await this.#fail(tx, reason);
    }
    const { baseFeePerGas } = await client.getBlock({ blockTag: "latest" });
    // Only the current base fee is charged. The double leaves room for it to rise.
    const maxFeePerGas = (baseFeePerGas ?? (await client.getGasPrice())) * 2n;
    if (gas * maxFeePerGas > maxFee) {
      onEvent?.({ type: "held", purpose: tx.purpose, error: `it could cost ${gas * maxFeePerGas} wei, the limit is ${maxFee}` });
      return null;
    }
    const [onChain, last] = await Promise.all([
      client.getTransactionCount({ address: account.address, blockTag: "latest" }),
      store.lastNonce(this.sender),
    ]);
    const nonce = Math.max(onChain, last === null ? 0 : last + 1);
    const refusal = refuse === undefined ? null : await refuse(tx, nonce);
    if (refusal !== null) return await this.#fail(tx, refusal);
    const chainId = client.chain?.id ?? (await client.getChainId());
    const raw = await account.signTransaction({
      type: "eip1559", chainId, nonce, gas, maxFeePerGas, maxPriorityFeePerGas: 0n, to: tx.to, data: tx.data, value: tx.value,
    });
    const hash = keccak256(raw);
    await store.markSent(tx.id, { nonce, hash, raw });
    await this.#broadcast(raw);
    onEvent?.({ type: "sent", purpose: tx.purpose, hash });
    return { ...tx, status: "sent", nonce, hash, raw, sentAt: new Date() };
  }

  async #fail(tx: OutboxTx, error: string): Promise<null> {
    await this.#options.store.markFailed(tx.id, error);
    this.#options.onEvent?.({ type: "failed", purpose: tx.purpose, error });
    return null;
  }

  /** Returns why the RPC didn't take it. That says little: the same bytes may already be on their way. The receipt decides. */
  async #broadcast(raw: Hex): Promise<unknown> {
    try {
      await this.#options.client.sendRawTransaction({ serializedTransaction: raw });
      this.#refusal = null;
      return null;
    } catch (error) {
      this.#refusal = { hash: keccak256(raw), reason: error instanceof BaseError ? error.details || error.shortMessage : String(error) };
      return error;
    }
  }

  /** Waits for the receipt. Returns false when it isn't there yet. */
  async #settle(tx: OutboxTx, signal?: AbortSignal): Promise<boolean> {
    const { store, client, onEvent } = this.#options;
    const { hash, raw, nonce } = tx;
    if (hash === null || raw === null || nonce === null) throw new Error(`transaction ${tx.id} was sent without a hash`);
    const deadline = Date.now() + (this.#options.receiptWaitMs ?? RECEIPT_WAIT_MS);
    do {
      if (await this.#noteReceipt(tx, hash)) return true;
      await sleep(RECEIPT_POLL_MS, undefined, signal === undefined ? {} : { signal });
    } while (Date.now() < deadline);

    if (Date.now() - (tx.sentAt?.getTime() ?? 0) > this.#patienceMs) {
      const isTaken = (await client.getTransactionCount({ address: this.#options.account.address, blockTag: "latest" })) > nonce;
      // It may be this very transaction that used the nonce, a moment after the last look.
      if (isTaken && (await this.#noteReceipt(tx, hash))) return true;
      // The same bytes go out again. When their fee is too low by now, new ones take their place with the same nonce.
      if (isTaken ? this.#isTakenForLong(hash) : isFeeTooLow(await this.#broadcast(raw))) await store.markQueued(tx.id);
    } else {
      await this.#broadcast(raw);
    }
    if (Date.now() - tx.createdAt.getTime() > 10 * this.#patienceMs) {
      onEvent?.({ type: "late", purpose: tx.purpose, hash, refusal: this.#refusal?.hash === hash ? this.#refusal.reason : null });
    }
    return false;
  }

  /** Stores what the receipt says. Returns false when there is none. */
  async #noteReceipt(tx: OutboxTx, hash: Hex): Promise<boolean> {
    const { store, client, onEvent } = this.#options;
    const receipt = await client.getTransactionReceipt({ hash }).catch((error: unknown) => {
      if (error instanceof TransactionReceiptNotFoundError || error instanceof TransactionNotFoundError) return null;
      throw error;
    });
    if (receipt === null) return false;
    if (receipt.status === "success") {
      await store.markConfirmed(tx.id, { gasUsed: receipt.gasUsed, feePaid: receipt.gasUsed * receipt.effectiveGasPrice });
      onEvent?.({ type: "confirmed", purpose: tx.purpose, hash });
    } else {
      await this.#fail(tx, "reverted on chain");
    }
    return true;
  }

  /**
   * Whether another transaction has the nonce, so that this one can never be mined. Starting over
   * takes the next nonce, and would pay a second time if it was mined after all. One RPC server can
   * know the nonce before another one knows the receipt, so this has to last a while.
   */
  #isTakenForLong(hash: Hex): boolean {
    if (this.#taken?.hash !== hash) this.#taken = { hash, since: Date.now() };
    return Date.now() - this.#taken.since >= this.#patienceMs;
  }
}
