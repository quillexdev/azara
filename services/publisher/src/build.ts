// Turns an order into a ledger, its payouts and its Merkle tree.
import type { TransferStore } from "@azara/chain/balances";
import { reconcileLedger } from "@azara/chain/reconcile";
import { buildLedgerInput } from "@azara/chain/snapshot";
import type { BlockWindow } from "@azara/chain/snapshot";
import { AzaraError, computeEpoch, writeLedger, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, EpochResult, LedgerInput } from "@azara/protocol";
import type { PublicClient } from "viem";
import type { EpochOrder } from "./plan.ts";

export type BuiltEpoch = { input: LedgerInput; bytes: Uint8Array; result: EpochResult };

/** From docs/02 section 7. */
const LARGEST_LEDGER = 120_000_000;

/**
 * Whether there was anybody to pay. The engine stops with the same code when there was not, and when nobody gets
 * enough. An account that passes tokens on within the same block has held them for no time at all.
 */
function hasHolder(input: LedgerInput): boolean {
  if (input.mode === "fixed-split") return true;
  const { distributor, exclude, opening, transfers, startBlock, endBlock } = input;
  const weights = new Map<Address, bigint>();
  const add = (account: Address, weight: bigint) => weights.set(account, (weights.get(account) ?? 0n) + weight);
  for (const { account, balance } of opening) add(account, balance * (endBlock - startBlock));
  for (const { block, from, to, amount } of transfers) {
    add(from, -amount * (endBlock - block));
    add(to, amount * (endBlock - block));
  }
  const excluded = new Set<Address>([ZERO_ADDRESS, distributor, ...exclude]);
  return [...weights].some(([account, weight]) => weight > 0n && !excluded.has(account));
}

function compute(input: LedgerInput, bytes: Uint8Array): EpochResult {
  try {
    return computeEpoch(bytes);
  } catch (error) {
    if (!(error instanceof AzaraError)) throw error;
    if (error.code === "NO_RECIPIENTS") {
      const reason = hasHolder(input) ? "nobody reaches the minimum payout" : "nobody held the token, or only excluded accounts did";
      throw new AzaraError(error.code, reason, { cause: error });
    }
    // The ledger is well-formed, so these two say something about the token.
    if (error.code === "NEGATIVE_BALANCE") {
      throw new AzaraError("RECONCILIATION_FAILED", "an account sent more tokens than it had", { cause: error });
    }
    if (error.code === "OVERFLOW") {
      throw new AzaraError("CAPACITY_EXCEEDED", "the balances of this token are too large to compute with", { cause: error });
    }
    throw error;
  }
}

export type BuildContext = { store: TransferStore; chainId: number; maxTransfers: number };

/** Throws BLOCK_NOT_FOUND while the transfers are not read far enough, and NO_RECIPIENTS when nobody gets anything. */
export async function computeOrder({ store, chainId, maxTransfers }: BuildContext, order: EpochOrder, window: BlockWindow): Promise<BuiltEpoch> {
  const input = await buildLedgerInput({ store, chainId: BigInt(chainId), window, maxTransfers, ...order });
  const bytes = writeLedger(input);
  return { input, bytes, result: compute(input, bytes) };
}

/** Computes a new epoch and checks its balances against the token. */
export async function buildEpoch(
  context: BuildContext & { client: PublicClient; maxRecipients: number }, order: EpochOrder, window: BlockWindow,
): Promise<BuiltEpoch> {
  const built = await computeOrder(context, order, window);
  const { input, result } = built;
  if (result.payouts.length > context.maxRecipients) {
    throw new AzaraError("CAPACITY_EXCEEDED", `${result.payouts.length} accounts would be paid, the limit is ${context.maxRecipients}`);
  }
  if (built.bytes.length > LARGEST_LEDGER) {
    throw new AzaraError("CAPACITY_EXCEEDED", `the ledger would have ${built.bytes.length} bytes, the limit is ${LARGEST_LEDGER}`);
  }
  if (input.mode === "holders-twab") {
    const { ok, differences } = await reconcileLedger(context, input, result.dataHash);
    if (!ok) throw new AzaraError("RECONCILIATION_FAILED", differences.slice(0, 3).join("; "));
  }
  return built;
}
