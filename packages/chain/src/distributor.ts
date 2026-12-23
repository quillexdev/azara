// What a distributor says about itself, all read at the same block. The publisher and
// the attester both use this, each with its own RPC.
import { distributorAbi, EPOCH_STATUSES } from "@azara/protocol/abi";
import type { EpochStatus } from "@azara/protocol/abi";
import type { Address, Hex } from "@azara/protocol";
import type { PublicClient } from "viem";

export type EpochOnChain = {
  id: bigint;
  status: EpochStatus;
  root: Hex;
  dataHash: Hex;
  policyHash: Hex;
  total: bigint;
  periodStart: bigint;
  periodEnd: bigint;
  proposedAt: bigint;
  /** When people can claim. Zero as long as nobody has confirmed it. */
  claimableAt: bigint;
};

export type DistributorState = {
  address: Address;
  asset: Address;
  publisher: Address;
  attester: Address;
  reviewPeriod: bigint;
  staleAfter: bigint;
  /** What no epoch has reserved yet. */
  available: bigint;
  nextPeriodStart: bigint;
  policyHash: Hex;
  /** Announced rules. They apply to the first period that starts at `effectiveAt` or later. */
  pendingPolicy: { policyHash: Hex; effectiveAt: bigint } | null;
  /** The newest epoch. Null before the first one. */
  last: EpochOnChain | null;
};

const lower = (address: string) => address.toLowerCase() as Address;

/**
 * Reads one distributor. viem joins calls made at the same moment into one request, so
 * reading many costs little. Never read one whose asset Azara doesn't support that way: a
 * hostile token could use up the gas of the request that it shares with others.
 */
export async function readDistributor(
  client: PublicClient,
  address: Address,
  blockNumber: bigint,
): Promise<DistributorState> {
  const read = { abi: distributorAbi, address, blockNumber } as const;
  const [asset, publisher, attester, reviewPeriod, staleAfter, available, nextPeriodStart, policyHash, pending, epochCount] =
    await Promise.all([
      client.readContract({ ...read, functionName: "asset" }),
      client.readContract({ ...read, functionName: "publisher" }),
      client.readContract({ ...read, functionName: "attester" }),
      client.readContract({ ...read, functionName: "reviewPeriod" }),
      client.readContract({ ...read, functionName: "staleAfter" }),
      client.readContract({ ...read, functionName: "available" }),
      client.readContract({ ...read, functionName: "nextPeriodStart" }),
      client.readContract({ ...read, functionName: "policyHash" }),
      client.readContract({ ...read, functionName: "pendingPolicy" }),
      client.readContract({ ...read, functionName: "epochCount" }),
    ]);
  const [pendingHash, effectiveAt] = pending;
  return {
    address,
    asset: lower(asset),
    publisher: lower(publisher),
    attester: lower(attester),
    reviewPeriod,
    staleAfter,
    available,
    nextPeriodStart,
    policyHash,
    pendingPolicy: effectiveAt === 0n ? null : { policyHash: pendingHash, effectiveAt },
    last: epochCount === 0n ? null : await readEpoch(client, address, epochCount, blockNumber),
  };
}

/** Null for an ID that was never used. */
export async function readEpoch(
  client: PublicClient,
  address: Address,
  id: bigint,
  blockNumber?: bigint,
): Promise<EpochOnChain | null> {
  const read = { abi: distributorAbi, address, args: [id], ...(blockNumber === undefined ? {} : { blockNumber }) } as const;
  const [epoch, status] = await Promise.all([
    client.readContract({ ...read, functionName: "epoch" }),
    client.readContract({ ...read, functionName: "statusOf" }),
  ]);
  const name = EPOCH_STATUSES[status];
  if (name === undefined) throw new Error(`${address} reports the unknown status ${status} for epoch ${id}`);
  if (name === "None") return null;
  const { root, dataHash, policyHash, total, periodStart, periodEnd, proposedAt, claimableAt } = epoch;
  return { id, status: name, root, dataHash, policyHash, total, periodStart, periodEnd, proposedAt, claimableAt };
}

const HOUR = 3_600n;

/**
 * The last moment to cancel a confirmed epoch that nobody could check, with some time to spare for
 * the transaction. After that, people can claim, and nobody can stop it any more.
 */
export function lastCall({ claimableAt, reviewPeriod }: { claimableAt: bigint; reviewPeriod: bigint }): bigint {
  return claimableAt - (reviewPeriod / 4n < HOUR ? reviewPeriod / 4n : HOUR);
}

/** The rules for a period that starts at `periodStart`, as the contract will choose them. */
export function policyHashFor(
  { policyHash, pendingPolicy }: Pick<DistributorState, "policyHash" | "pendingPolicy">,
  periodStart: bigint,
): Hex {
  return pendingPolicy !== null && periodStart >= pendingPolicy.effectiveAt ? pendingPolicy.policyHash : policyHash;
}

/**
 * Whether announced rules take over right after this period. Its epoch doesn't wait for the minimum
 * pool, because the contract only lets new rules start after an epoch that covers everything before
 * them. Otherwise an old minimum that is never reached could not even be lowered.
 */
export function isLastBeforeNewRules({ pendingPolicy }: Pick<DistributorState, "pendingPolicy">, { start, end }: { start: bigint; end: bigint }): boolean {
  return pendingPolicy !== null && start < pendingPolicy.effectiveAt && pendingPolicy.effectiveAt <= end;
}
