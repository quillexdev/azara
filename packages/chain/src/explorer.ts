// Blockscout, the block explorer of both networks. Nothing depends on it: it only
// saves time or shows more. The private rehearsal chain has none.
import type { Address, Hex } from "@azara/protocol";
import type { PublicClient } from "viem";
import { z } from "zod";

const TIMEOUT_MS = 20_000;

const creation = z.object({ result: z.array(z.object({ txHash: z.string() })).nullable() });
const holders = z.object({
  items: z.array(
    z.object({
      address: z.object({ hash: z.string(), is_contract: z.boolean().nullish(), name: z.string().nullish() }),
      value: z.string(),
    }),
  ),
});
const source = z.object({ result: z.array(z.object({ SourceCode: z.string().optional() })) });
const submitted = z.object({ status: z.string(), message: z.string().optional(), result: z.string().nullish() });

export type Holder = { address: Address; balance: bigint; isContract: boolean; name: string | null };

export type SourceSubmission = {
  address: Address;
  /** For example "src/AzaraFactory.sol:AzaraFactory". */
  contractName: string;
  /** For example "v0.8.30+commit.73712a01". */
  compilerVersion: string;
  standardJson: string;
  constructorArgs: Hex;
};

export class Explorer {
  readonly #api: string;

  /** `apiUrl` ends in `/api`, with or without a slash after it. */
  constructor(apiUrl: string) {
    this.#api = apiUrl.replace(/\/+$/, "");
  }

  async #get(path: string): Promise<unknown> {
    const response = await fetch(`${this.#api}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`the explorer answered with status ${response.status}`);
    return await response.json();
  }

  async creationTx(address: Address): Promise<Hex | null> {
    const body = await this.#get(`?module=contract&action=getcontractcreation&contractaddresses=${address}`);
    return (creation.parse(body).result?.[0]?.txHash as Hex | undefined) ?? null;
  }

  /** The largest holders, in descending order. */
  async topHolders(token: Address): Promise<Holder[]> {
    const { items } = holders.parse(await this.#get(`/v2/tokens/${token}/holders`));
    return items.map(({ address, value }) => ({
      address: address.hash.toLowerCase() as Address,
      balance: BigInt(value),
      isContract: address.is_contract === true,
      name: address.name ?? null,
    }));
  }

  async isVerified(address: Address): Promise<boolean> {
    const { result } = source.parse(await this.#get(`?module=contract&action=getsourcecode&address=${address}`));
    return (result[0]?.SourceCode ?? "") !== "";
  }

  /** Hands in the source. Whether it was accepted shows in `isVerified` a little later. */
  async submitSource(submission: SourceSubmission): Promise<void> {
    const response = await fetch(`${this.#api}?module=contract&action=verifysourcecode`, {
      body: new URLSearchParams({
        codeformat: "solidity-standard-json-input",
        contractaddress: submission.address,
        contractname: submission.contractName,
        compilerversion: submission.compilerVersion,
        sourceCode: submission.standardJson,
        constructorArguements: submission.constructorArgs.slice(2), // the parameter really is spelled this way
        autodetectConstructorArguments: "false",
      }),
      method: "POST",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`the explorer answered with status ${response.status}`);
    const { status, message, result } = submitted.parse(await response.json());
    if (status !== "1") throw new Error(`the explorer refused the source: ${result ?? message ?? "no reason given"}`);
  }
}

/** The first block that has code at `address`, by halving the range. Needs an RPC that keeps old state. */
async function searchCreationBlock(client: PublicClient, address: Address): Promise<bigint> {
  let without = -1n;
  let withCode = await client.getBlockNumber();
  while (withCode - without > 1n) {
    const middle = (withCode + without) / 2n;
    if ((await client.getCode({ address, blockNumber: middle })) === undefined) without = middle;
    else withCode = middle;
  }
  return withCode;
}

/**
 * A block no later than the one that created `address`. Asks the explorer, then searches the
 * old state, and settles for the first block of the chain when neither can answer.
 */
export async function creationBlock(client: PublicClient, address: Address, explorer: Explorer | null): Promise<bigint> {
  try {
    const hash = await explorer?.creationTx(address);
    if (hash !== undefined && hash !== null) return (await client.getTransactionReceipt({ hash })).blockNumber;
  } catch {
    // The search below needs no explorer.
  }
  return await searchCreationBlock(client, address).catch(() => 0n);
}
