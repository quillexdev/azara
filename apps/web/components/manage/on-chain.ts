// Who may change a distributor and what is about to change, read from the contract itself. The API
// is some seconds behind the chain, and a page that hands out rights must not go by yesterday's
// owner. This needs viem, so it loads with the detail page of Manage and with nothing else.
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi, EPOCH_STATUSES } from "@azara/protocol/abi";
import type { EpochStatus } from "@azara/protocol/abi";
import { BaseError, erc20Abi, HttpRequestError, TimeoutError } from "viem";
import type { ChainClient } from "@/lib/chain.ts";

export type LatestEpoch = {
  id: number;
  status: EpochStatus;
  total: bigint;
  periodStart: number;
  periodEnd: number;
  /** Null until the attester has confirmed it. */
  claimableAt: number | null;
};

export type OnChain = {
  owner: Address;
  /** Null when the ownership isn't offered to anybody. */
  pendingOwner: Address | null;
  publisher: Address;
  attester: Address;
  pendingOperators: { publisher: Address; attester: Address; effectiveAt: number } | null;
  policyHash: Hex;
  pendingPolicy: { policyHash: Hex; effectiveAt: number } | null;
  nextPeriodStart: number;
  /** Null before the first one. Only the latest epoch can still be stopped. */
  latest: LatestEpoch | null;
};

export async function readOnChain(client: ChainClient, address: Address): Promise<OnChain> {
  const contract = { address, abi: distributorAbi } as const;
  const [owner, pendingOwner, publisher, attester, roles, policyHash, policy, nextPeriodStart, epochCount] = await Promise.all([
    client.readContract({ ...contract, functionName: "owner" }),
    client.readContract({ ...contract, functionName: "pendingOwner" }),
    client.readContract({ ...contract, functionName: "publisher" }),
    client.readContract({ ...contract, functionName: "attester" }),
    client.readContract({ ...contract, functionName: "pendingRoles" }),
    client.readContract({ ...contract, functionName: "policyHash" }),
    client.readContract({ ...contract, functionName: "pendingPolicy" }),
    client.readContract({ ...contract, functionName: "nextPeriodStart" }),
    client.readContract({ ...contract, functionName: "epochCount" }),
  ]);
  const [nextPublisher, nextAttester, rolesAt] = roles;
  const [nextPolicy, policyAt] = policy;
  return {
    owner: lower(owner),
    pendingOwner: pendingOwner === ZERO_ADDRESS ? null : lower(pendingOwner),
    publisher: lower(publisher),
    attester: lower(attester),
    // The contract marks with a zero that nothing is scheduled.
    pendingOperators: rolesAt === 0n ? null : { publisher: lower(nextPublisher), attester: lower(nextAttester), effectiveAt: Number(rolesAt) },
    policyHash,
    pendingPolicy: policyAt === 0n ? null : { policyHash: nextPolicy, effectiveAt: Number(policyAt) },
    nextPeriodStart: Number(nextPeriodStart),
    latest: epochCount === 0n ? null : await readEpoch(client, address, epochCount),
  };
}

async function readEpoch(client: ChainClient, address: Address, id: bigint): Promise<LatestEpoch> {
  const contract = { address, abi: distributorAbi, args: [id] } as const;
  const [status, epoch] = await Promise.all([
    client.readContract({ ...contract, functionName: "statusOf" }),
    client.readContract({ ...contract, functionName: "epoch" }),
  ]);
  const { total, periodStart, periodEnd, claimableAt } = epoch;
  return {
    id: Number(id), status: EPOCH_STATUSES[status] ?? "None", total,
    periodStart: Number(periodStart), periodEnd: Number(periodEnd), claimableAt: claimableAt === 0n ? null : Number(claimableAt),
  };
}

export type ForeignToken = { symbol: string; decimals: number; balance: bigint };

/** What a distributor holds of a token that it never pays out. Null when the address isn't an ERC-20 token. */
export async function readForeign(client: ChainClient, distributor: Address, token: Address): Promise<ForeignToken | null> {
  if (token === ZERO_ADDRESS) return { symbol: "ETH", decimals: 18, balance: await client.getBalance({ address: distributor }) };
  if ((await client.getCode({ address: token })) === undefined) return null;
  const contract = { address: token, abi: erc20Abi } as const;
  const [symbol, decimals, balance] = await client.multicall({
    contracts: [
      { ...contract, functionName: "symbol" }, { ...contract, functionName: "decimals" },
      { ...contract, functionName: "balanceOf", args: [distributor] },
    ],
  });
  for (const { error } of [decimals, balance]) if (isSilence(error)) throw error;
  if (decimals.status === "failure" || balance.status === "failure") return null;
  // Some old tokens answer with something else than a text.
  return { symbol: symbol.result ?? "tokens", decimals: decimals.result, balance: balance.result };
}

/** A node that doesn't answer says nothing about the token. */
function isSilence(error: Error | undefined): error is BaseError {
  return error instanceof BaseError && error.walk((cause) => cause instanceof HttpRequestError || cause instanceof TimeoutError) !== null;
}

const lower = (address: Address) => address.toLowerCase() as Address;

// ------------------------------------------------------- transactions

const on = (to: Address) => ({ to, abi: distributorAbi }) as const;

export const cancelEpoch = (distributor: Address, id: number) => ({ ...on(distributor), functionName: "cancel", args: [BigInt(id)] }) as const;
export const schedulePolicy = (distributor: Address, hash: Hex) => ({ ...on(distributor), functionName: "schedulePolicy", args: [hash] }) as const;
export const cancelPolicy = (distributor: Address) => ({ ...on(distributor), functionName: "cancelScheduledPolicy", args: [] }) as const;
export const scheduleOperators = (distributor: Address, publisher: Address, attester: Address) =>
  ({ ...on(distributor), functionName: "scheduleRoles", args: [publisher, attester] }) as const;
export const cancelOperators = (distributor: Address) => ({ ...on(distributor), functionName: "cancelScheduledRoles", args: [] }) as const;
export const applyOperators = (distributor: Address) => ({ ...on(distributor), functionName: "applyRoles", args: [] }) as const;
/** Null takes an offer back that nobody has accepted yet. */
export const offerOwnership = (distributor: Address, owner: Address | null) =>
  ({ ...on(distributor), functionName: "transferOwnership", args: [owner ?? ZERO_ADDRESS] }) as const;
export const acceptOwnership = (distributor: Address) => ({ ...on(distributor), functionName: "acceptOwnership", args: [] }) as const;
export const returnToken = (distributor: Address, token: Address, to: Address, amount: bigint) =>
  ({ ...on(distributor), functionName: "rescue", args: [token, to, amount] }) as const;
