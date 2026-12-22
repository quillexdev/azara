// The transaction that creates a distributor, and how to find that distributor again, whatever
// happened to the page in the meantime. This needs viem, so it loads with the last click.
import type { Address, Hex } from "@azara/protocol";
import { factoryAbi, splitterAbi } from "@azara/protocol/abi";
import { decodeAbiParameters, encodeFunctionData, parseEventLogs, sliceHex } from "viem";
import type { TransactionReceipt } from "viem";
import type { ChainClient } from "@/lib/chain.ts";
import type { Creation } from "./create.ts";

export function createCall(factory: Address, creation: Creation, policyHash: Hex, salt: Hex) {
  const { owner, asset, startAt, reviewPeriod, claimWindow, splitter } = creation;
  const params = {
    owner, asset, reviewPeriod: BigInt(reviewPeriod), claimWindow: BigInt(claimWindow), startAt: BigInt(startAt), policyHash, salt,
  };
  return splitter === null
    ? ({ to: factory, abi: factoryAbi, functionName: "createDistributor", args: [params] } as const)
    : ({
        to: factory, abi: factoryAbi, functionName: "createDistributorWithSplitter", args: [params, splitter.beneficiary, splitter.shareBps],
      } as const);
}

/**
 * The address that this call would give to the distributor. It follows from the sender, the salt and
 * the settings, so it stays right however long the transaction takes. Null when the call would fail.
 */
export async function predictDistributor(client: ChainClient, sender: Address, call: ReturnType<typeof createCall>): Promise<Address | null> {
  try {
    const { data = "0x" } = await client.call({ account: sender, to: call.to, data: encodeFunctionData(call) });
    const [distributor] = decodeAbiParameters([{ type: "address" }], sliceHex(data, 0, 32)); // both functions return it first
    return lower(distributor);
  } catch {
    return null;
  }
}

export async function isCreated(client: ChainClient, factory: Address, distributor: Address): Promise<boolean> {
  return await client.readContract({ address: factory, abi: factoryAbi, functionName: "isDistributor", args: [distributor] });
}

/** What the factory made in this transaction. */
export function createdIn({ logs }: Pick<TransactionReceipt, "logs">, factory: Address): { distributor: Address; splitter: Address | null } | null {
  const own = logs.filter(({ address }) => lower(address) === factory);
  const [created] = parseEventLogs({ abi: factoryAbi, eventName: "DistributorCreated", logs: own });
  const [split] = parseEventLogs({ abi: factoryAbi, eventName: "SplitterCreated", logs: own });
  if (created === undefined) return null;
  return { distributor: lower(created.args.distributor), splitter: split === undefined ? null : lower(split.args.splitter) };
}

/**
 * True when the factory made this splitter with exactly these settings. Anybody can add a splitter
 * to any distributor and name themselves as its beneficiary, so an address from the API isn't enough.
 */
export async function isSplitterOf(
  client: ChainClient,
  factory: Address,
  splitter: Address,
  { distributor, beneficiary, shareBps }: { distributor: Address; beneficiary: Address; shareBps: number },
): Promise<boolean> {
  const contract = { address: splitter, abi: splitterAbi } as const;
  const [isKnown, ...settings] = await Promise.all([
    client.readContract({ address: factory, abi: factoryAbi, functionName: "isSplitter", args: [splitter] }),
    client.readContract({ ...contract, functionName: "distributor" }),
    client.readContract({ ...contract, functionName: "beneficiary" }),
    client.readContract({ ...contract, functionName: "shareBps" }),
  ]);
  return isKnown && lower(settings[0]) === distributor && lower(settings[1]) === beneficiary && settings[2] === shareBps;
}

/** An address without code of its own is a single key. So is one that only borrows code (EIP-7702). */
export async function isSingleKey(client: ChainClient, address: Address): Promise<boolean> {
  const code = (await client.getCode({ address })) ?? "0x";
  return code === "0x" || code.startsWith("0xef0100");
}

const lower = (address: Address) => address.toLowerCase() as Address;
