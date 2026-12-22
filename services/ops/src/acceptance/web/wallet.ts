// A wallet for the browser. Pages find it as EIP-6963 describes, and this process answers whatever
// they ask of it. The key never enters a page, which only gets addresses, hashes and signatures.
import { randomUUID } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
import type { Address, Hex } from "@azara/protocol";
import { toHex } from "viem";
import type { PublicClient, TransactionReceipt } from "viem";
import { z } from "zod";
import { lowercase } from "../../context.ts";
import { present } from "../check.ts";
import type { Call, Wallet } from "../wallets.ts";

export const WALLET_NAME = "Azara test wallet";

/** What a wallet answers when it doesn't do something, from EIP-1193 and EIP-3085. */
const DECLINED = 4001;
const UNSUPPORTED = 4200;
const UNKNOWN_NETWORK = 4902;
const FAILED = -32_603;

class Refusal extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** Announces the wallet, and hands every request to this process. Runs in the page before anything else. */
const ANNOUNCE = `(() => {
  const listeners = new Map();
  const listenersOf = (event) => listeners.get(event) ?? [];
  const provider = {
    on: (event, listener) => (listeners.set(event, [...listenersOf(event), listener]), provider),
    removeListener: (event, listener) => (listeners.set(event, listenersOf(event).filter((one) => one !== listener)), provider),
    async request({ method, params }) {
      const { result, error, events } = await window.azaraWallet(method, params ?? []);
      for (const [event, value] of events) for (const listener of listenersOf(event)) listener(value);
      if (error !== undefined) throw Object.assign(new Error(error.message), { code: error.code });
      return result;
    },
  };
  const icon = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 28 28'%3E%3Ccircle cx='14' cy='14' r='14' fill='%234c6157'/%3E%3C/svg%3E";
  const info = { uuid: "${randomUUID()}", name: "${WALLET_NAME}", icon, rdns: "azara.test" };
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
})();`;

type Answer = { result?: unknown; error?: { code: number; message: string }; events: [name: string, value: unknown][] };

const hex = z.string().regex(/^0x[0-9a-fA-F]*$/).transform((value) => value as Hex);
const account = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(lowercase);
const quantity = hex.transform(BigInt);
const transaction = z.object({
  from: account, to: account, data: hex.default("0x"), value: quantity.default(0n), gas: quantity.optional(), chainId: quantity.optional(),
});
const network = z.object({ chainId: quantity.transform(Number) });
const newNetwork = network.extend({
  chainName: z.string().min(1), rpcUrls: z.array(z.url()).min(1), nativeCurrency: z.object({ symbol: z.literal("ETH"), decimals: z.literal(18) }),
});
const typedData = z.object({
  types: z.record(z.string(), z.array(z.object({ name: z.string(), type: z.string() }))),
  domain: z.object({ name: z.string(), version: z.string(), chainId: z.coerce.number(), verifyingContract: account }),
  primaryType: z.string(),
  message: z.record(z.string(), z.unknown()),
});
export type TypedData = z.infer<typeof typedData>;

export type BrowserWalletOptions = {
  /** Holds the key, and sends the transactions. */
  wallet: Wallet;
  client: PublicClient;
  /** The network of the website. */
  chainId: number;
  /** What the page knows as the account, when that is a contract that the wallet controls. */
  address?: Address;
  /** Gets every transaction of the page and returns what is sent instead. Throws for one that must not be sent. */
  review?: (call: Call) => Call;
};

/** One wallet can be in several browsers, one after the other. It remembers that it is connected, as a real one does. */
export class BrowserWallet {
  readonly address: Address;
  /** Everything that needed a yes, in order, whatever the answer was. */
  readonly asked: string[] = [];
  /** What the page had signed. */
  readonly signed: TypedData[] = [];
  /** Says no to everything that needs a yes. */
  isDeclining = false;
  /** The network that the wallet is on. */
  chainId: number;
  /** The networks that it knows. For any other, a page has to say what it is first. */
  readonly networks: Set<number>;
  /** Called while a page waits for a yes. */
  whileAsked: (method: string) => Promise<void> = () => Promise.resolve();
  readonly #options: BrowserWalletOptions;
  readonly #sent: Promise<TransactionReceipt>[] = [];
  #isConnected = false;

  constructor(options: BrowserWalletOptions) {
    this.#options = options;
    this.address = options.address ?? options.wallet.address;
    this.chainId = options.chainId;
    this.networks = new Set([options.chainId]);
  }

  async install(context: BrowserContext): Promise<void> {
    await context.exposeFunction("azaraWallet", (method: string, params: readonly unknown[]) => this.answer(method, params));
    await context.addInitScript(ANNOUNCE);
  }

  /** How many transactions the page has sent with it. */
  get count(): number {
    return this.#sent.length;
  }

  /** The receipt of the newest transaction. Fails when that one was refused, or failed on chain. */
  async receipt(): Promise<TransactionReceipt> {
    return await present(this.#sent.at(-1), "the page has sent no transaction");
  }

  async answer(method: string, params: readonly unknown[]): Promise<Answer> {
    const events: Answer["events"] = [];
    try {
      return { result: (await this.#handle(method, params, events)) ?? null, events };
    } catch (error) {
      const code = error instanceof Refusal ? error.code : FAILED;
      return { error: { code, message: error instanceof Error ? error.message : String(error) }, events };
    }
  }

  async #handle(method: string, params: readonly unknown[], events: Answer["events"]): Promise<unknown> {
    const moveTo = (chainId: number) => {
      this.chainId = chainId;
      events.push(["chainChanged", toHex(chainId)]);
    };
    switch (method) {
      case "eth_chainId":
        return toHex(this.chainId);
      case "eth_accounts":
        return this.#isConnected ? [this.address] : [];
      case "eth_requestAccounts":
        if (!this.#isConnected) await this.#confirm(method);
        this.#isConnected = true;
        return [this.address];
      case "wallet_revokePermissions":
        this.#isConnected = false;
        return null;
      case "wallet_switchEthereumChain": {
        const { chainId } = network.parse(params[0]);
        if (!this.networks.has(chainId)) throw new Refusal(UNKNOWN_NETWORK, `Unrecognized chain ID ${chainId}.`);
        await this.#confirm(method);
        moveTo(chainId);
        return null;
      }
      case "wallet_addEthereumChain": {
        const { chainId } = newNetwork.parse(params[0]);
        await this.#confirm(method);
        this.networks.add(chainId);
        moveTo(chainId);
        return null;
      }
      case "eth_sendTransaction":
        return await this.#send(params[0]);
      case "eth_signTypedData_v4":
        return await this.#sign(params);
      default: {
        if (!method.startsWith("eth_") || method.startsWith("eth_sign")) throw new Refusal(UNSUPPORTED, `The wallet doesn't support ${method}.`);
        const answer: unknown = await this.#options.client.request({ method, params } as never);
        return answer;
      }
    }
  }

  async #confirm(method: string): Promise<void> {
    this.asked.push(method);
    await this.whileAsked(method);
    if (this.isDeclining) throw new Refusal(DECLINED, "The user rejected the request.");
  }

  /** Answers as soon as the network has the transaction, as wallets do. */
  async #send(request: unknown): Promise<Hex> {
    const { wallet, chainId, review } = this.#options;
    const { from, to, data, value, gas, chainId: wanted } = transaction.parse(request);
    await this.#confirm("eth_sendTransaction");
    if (from !== this.address) throw new Error(`the page wants to send from ${from}, which is not the account of this wallet`);
    // A real wallet would send it anyway, to whatever is at this address on another network.
    const isElsewhere = this.chainId !== chainId || (wanted !== undefined && wanted !== BigInt(chainId));
    const call: Call = { to, data, value, ...(gas === undefined ? {} : { gas }) };
    const hash = Promise.withResolvers<Hex>();
    const receipt = (async () => {
      if (isElsewhere) throw new Error(`the page has sent a transaction for network ${wanted ?? "unknown"} to a wallet on network ${this.chainId}`);
      return await wallet.send(review?.(call) ?? call, undefined, hash.resolve);
    })();
    receipt.then(({ transactionHash }) => {
      hash.resolve(transactionHash);
    }, hash.reject);
    this.#sent.push(receipt);
    return await hash.promise;
  }

  async #sign([signer, json]: readonly unknown[]): Promise<Hex> {
    const message = typedData.parse(JSON.parse(z.string().parse(json)));
    await this.#confirm("eth_signTypedData_v4");
    if (account.parse(signer) !== this.address) throw new Error("the page wants a signature of another account");
    this.signed.push(message);
    return await this.#options.wallet.account.signTypedData(message);
  }
}
