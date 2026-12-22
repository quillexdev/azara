// What a recompute has to match, read from the chain by the visitor's own browser. Azara's API only
// gives a hint: the transaction to look into. With a wrong one, there is one thing less to compare.
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi, factoryAbi } from "@azara/protocol/abi";
import { BaseError, ContractFunctionZeroDataError, parseEventLogs, TransactionReceiptNotFoundError } from "viem";
import type { ChainClient } from "../chain.ts";
import { settings } from "../config.ts";
import type { EpochRef } from "./target.ts";

export type OnChainEpoch = {
  root: Hex;
  dataHash: Hex;
  policyHash: Hex;
  total: bigint;
  periodStart: bigint;
  periodEnd: bigint;
  /** Only the event of the proposal names it. Null when its transaction isn't known. */
  recipients: number | null;
};

/** `no-distributor`: Azara's factory didn't create this contract, so nothing it says would mean anything. */
export type Lookup = OnChainEpoch | "no-distributor" | "no-epoch";

export async function readOnChain(client: ChainClient, { distributor, id }: EpochRef, proposeTx: Hex | null): Promise<Lookup> {
  if (!(await isDistributor(client, distributor))) return "no-distributor";
  const [epoch, recipients] = await Promise.all([
    client.readContract({ address: distributor, abi: distributorAbi, functionName: "epoch", args: [BigInt(id)] }),
    proposeTx === null ? null : readRecipients(client, { distributor, id }, proposeTx),
  ]);
  if (epoch.stored === 0) return "no-epoch";
  const { root, dataHash, policyHash, total, periodStart, periodEnd } = epoch;
  return { root, dataHash, policyHash, total, periodStart, periodEnd, recipients };
}

async function isDistributor(client: ChainClient, account: Address): Promise<boolean> {
  try {
    return await client.readContract({ address: settings.factory, abi: factoryAbi, functionName: "isDistributor", args: [account] });
  } catch (error) {
    // The factory has no code yet, so it hasn't created anything.
    if (error instanceof BaseError && error.walk((cause) => cause instanceof ContractFunctionZeroDataError) !== null) return false;
    throw error;
  }
}

async function readRecipients(client: ChainClient, { distributor, id }: EpochRef, hash: Hex): Promise<number | null> {
  try {
    const { logs } = await client.getTransactionReceipt({ hash });
    const events = parseEventLogs({ abi: distributorAbi, eventName: "EpochContext", logs, args: { epochId: BigInt(id) } });
    return events.find(({ address }) => address.toLowerCase() === distributor)?.args.recipients ?? null;
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return null;
    throw error;
  }
}
