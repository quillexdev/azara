// From the list of payouts to the chain and back: every amount and proof is checked against the
// root on chain, the claims are packed into transactions, and the receipt tells what came of them.
// This needs viem, so a page loads it once there is something to claim.
import { hashLeaf, verifyProof, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { decodeFunctionResult, encodeFunctionData, parseAbi, parseEventLogs } from "viem";
import type { TransactionReceipt } from "viem";
import type { ChainClient } from "@/lib/chain.ts";
import { ApiError, explainError } from "@/lib/errors.ts";
import type { Explanation } from "@/lib/errors.ts";
import { isDistributor } from "@/lib/factories.ts";
import { explainRevert, explainTriedClaim } from "@/lib/revert-text.ts";
import { revertName } from "@/lib/revert.ts";
import { CLAIMS_PER_TRANSACTION, payoutKey } from "./payouts.ts";
import type { Payout } from "./payouts.ts";

/** A payout with everything that a claim takes. */
export type Claim = Payout & { proof: Hex[] };

export type Refusal = { payout: Payout; explanation: Explanation };

export type CheckedClaims = {
  /** These would work right now. */
  ready: Claim[];
  /** Somebody has claimed these, and the API doesn't know it yet. */
  claimed: Payout[];
  refused: Refusal[];
};

/** The money has arrived, but somebody else has sent the claim. */
export const wasFirst = (payout: Payout): Refusal => ({ payout, explanation: explainRevert("AlreadyClaimed") });

const multicallAbi = parseAbi([
  "struct Call { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call[] calls) external payable returns (Result[] returnData)",
]);

/**
 * Finds out which of these payouts can be claimed right now. The API is only trusted to know which
 * ones there are. Whether amount and proof belong to the epoch is computed here with the root from
 * the chain, and then the contract itself is asked, without sending anything.
 */
export async function checkClaims(client: ChainClient, account: Address, payouts: readonly Payout[]): Promise<CheckedClaims> {
  const distributors = [...new Set(payouts.map(({ distributor }) => distributor))];
  const [areKnown, roots] = await Promise.all([
    Promise.all(distributors.map((address) => isDistributor(client, address))),
    Promise.all(payouts.map(async ({ distributor, epochId }) =>
      (await client.readContract({ address: distributor, abi: distributorAbi, functionName: "epoch", args: [BigInt(epochId)] })).root)),
  ]);
  const known = new Set(distributors.filter((_, index) => areKnown[index]));

  const checked: CheckedClaims = { ready: [], claimed: [], refused: [] };
  const plausible: Claim[] = [];
  for (const [index, payout] of payouts.entries()) {
    const refuse = (explanation: Explanation) => checked.refused.push({ payout, explanation });
    const { distributor, epochId, amount, proof } = payout;
    const root = roots[index] ?? "0x";
    if (!known.has(distributor)) refuse(explainRevert("UnknownDistributor"));
    else if (proof === null) refuse(explainError(new ApiError("LEDGER_NOT_FOUND", `no proof for ${payoutKey(payout)}`)));
    else {
      const leaf = hashLeaf({ chainId: BigInt(client.chain.id), distributor, epochId: BigInt(epochId), account, amount: BigInt(amount) });
      if (verifyProof(root, leaf, proof)) plausible.push({ ...payout, proof });
      else refuse(explainRevert("InvalidProof"));
    }
  }

  for (const { claim, works, error } of await simulate(client, account, plausible)) {
    if (works) checked.ready.push(claim);
    else if (error === "AlreadyClaimed") checked.claimed.push(claim);
    else checked.refused.push({ payout: claim, explanation: explainTriedClaim(error, claim.asset.address === ZERO_ADDRESS) });
  }
  return checked;
}

/** Asks the contracts what each claim would do right now. An error without a name is null. */
async function simulate(client: ChainClient, account: Address, claims: readonly Claim[]) {
  const batches = await Promise.all(batchesOf(claims).map(async (batch) => {
    const { data = "0x" } = await client.call(requestOf(client, account, batch));
    const results = decodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", data });
    return batch.map((claim, index) => ({
      claim, works: results[index]?.success ?? false, error: revertName(results[index]?.returnData ?? "0x"),
    }));
  }));
  return batches.flat();
}

export function batchesOf<T>(claims: readonly T[]): T[][] {
  return Array.from({ length: Math.ceil(claims.length / CLAIMS_PER_TRANSACTION) }, (_, index) =>
    claims.slice(index * CLAIMS_PER_TRANSACTION, (index + 1) * CLAIMS_PER_TRANSACTION));
}

/**
 * One transaction for up to 40 claims. A claim that fails doesn't stop the others, so this
 * transaction works even when nothing was claimed. Only its receipt tells, see `claimedIn`.
 */
export function claimAll(client: ChainClient, account: Address, claims: readonly Claim[]) {
  const calls = claims.map(({ distributor, epochId, amount, proof }) => ({
    target: distributor,
    allowFailure: true,
    callData: encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [BigInt(epochId), account, BigInt(amount), proof] }),
  }));
  return { to: multicallOf(client), abi: multicallAbi, functionName: "aggregate3", args: [calls] } as const;
}

/** Only the recipient itself can send this one, and all of the payout goes to `receiver`. */
export function claimTo({ distributor, epochId, amount, proof }: Claim, receiver: Address) {
  return { to: distributor, abi: distributorAbi, functionName: "claimTo", args: [BigInt(epochId), BigInt(amount), proof, receiver] } as const;
}

function requestOf(client: ChainClient, account: Address, claims: readonly Claim[]): { to: Address; data: Hex } {
  const { to, ...call } = claimAll(client, account, claims);
  return { to, data: encodeFunctionData(call) };
}

function multicallOf({ chain }: ChainClient): Address {
  const contract = chain.contracts?.multicall3;
  if (contract === undefined) throw new Error(`Multicall3 is unknown on ${chain.name}`);
  return contract.address;
}

/** What the network would charge right now for all of these claims, in wei. */
export async function costOf(client: ChainClient, payer: Address, account: Address, claims: readonly Claim[]): Promise<bigint> {
  const [price, ...gas] = await Promise.all([
    client.getGasPrice(),
    ...batchesOf(claims).map((batch) => client.estimateGas({ account: payer, ...requestOf(client, account, batch) })),
  ]);
  return price * gas.reduce((sum, units) => sum + units, 0n);
}

/** The keys of all payouts of this account that a transaction has really paid. */
export function claimedIn({ logs }: Pick<TransactionReceipt, "logs">, account: Address): Set<string> {
  return new Set(
    parseEventLogs({ abi: distributorAbi, eventName: "Claimed", logs })
      .filter(({ args }) => args.account.toLowerCase() === account)
      .map(({ address, args }) => payoutKey({ distributor: address.toLowerCase() as Address, epochId: Number(args.epochId) })),
  );
}
