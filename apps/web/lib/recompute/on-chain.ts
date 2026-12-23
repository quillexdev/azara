// What a recompute has to match, read from the chain by the visitor's own browser. Azara's API only
// gives a hint: the transaction to look into. With a wrong one, there is one thing less to compare.
import type { Hex } from "@azara/protocol";
import { distributorAbi, EPOCH_STATUSES } from "@azara/protocol/abi";
import type { EpochState } from "@azara/protocol/api";
import { parseEventLogs, TransactionReceiptNotFoundError } from "viem";
import type { ChainClient } from "../chain.ts";
import { isDistributor } from "../factories.ts";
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
  status: EpochState;
};

/** `no-distributor`: no factory of Azara created this contract, so nothing it says would mean anything. */
export type Lookup = OnChainEpoch | "no-distributor" | "no-epoch";

export async function readOnChain(client: ChainClient, { distributor, id }: EpochRef, proposeTx: Hex | null): Promise<Lookup> {
  if (!(await isDistributor(client, distributor))) return "no-distributor";
  const about = { address: distributor, abi: distributorAbi, args: [BigInt(id)] } as const;
  const [epoch, code, recipients] = await Promise.all([
    client.readContract({ ...about, functionName: "epoch" }),
    client.readContract({ ...about, functionName: "statusOf" }),
    proposeTx === null ? null : readRecipients(client, { distributor, id }, proposeTx),
  ]);
  const status = EPOCH_STATUSES[code] ?? "None";
  if (status === "None") return "no-epoch";
  const { root, dataHash, policyHash, total, periodStart, periodEnd } = epoch;
  // The API has the same names in small letters.
  return { root, dataHash, policyHash, total, periodStart, periodEnd, recipients, status: status.toLowerCase() as Lowercase<typeof status> };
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
