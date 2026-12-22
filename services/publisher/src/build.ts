// Turns an order into a ledger, its payouts and its Merkle tree.
import type { TransferStore } from "@azara/chain/balances";
import { reconcileLedger } from "@azara/chain/reconcile";
import { buildLedgerInput } from "@azara/chain/snapshot";
import type { BlockWindow } from "@azara/chain/snapshot";
import { AzaraError, computeEpoch, writeLedger } from "@azara/protocol";
import type { EpochResult, LedgerInput } from "@azara/protocol";
import type { PublicClient } from "viem";
import type { EpochOrder } from "./plan.ts";

export type BuiltEpoch = { input: LedgerInput; bytes: Uint8Array; result: EpochResult };

/** From docs/02 section 7. */
const LARGEST_LEDGER = 120_000_000;

function compute(bytes: Uint8Array): EpochResult {
  try {
    return computeEpoch(bytes);
  } catch (error) {
    if (!(error instanceof AzaraError)) throw error;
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
  return { input, bytes, result: compute(bytes) };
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
    const { ok, differences } = await reconcileLedger(context.client, input, result.dataHash);
    if (!ok) throw new AzaraError("RECONCILIATION_FAILED", differences.slice(0, 3).join("; "));
  }
  return built;
}
