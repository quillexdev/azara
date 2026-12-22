// Turns chain data into the input of the engine. The publisher and the attester both
// use this, each with its own RPC and its own store. See docs/04 section 2.
import { AzaraError } from "@azara/protocol";
import type { Address, Hex, LedgerInput, Policy, Transfer } from "@azara/protocol";
import type { PublicClient } from "viem";
import { balancesAt } from "./balances.ts";
import type { TransferStore } from "./balances.ts";
import { firstBlockAtOrAfter } from "./blocks.ts";
import type { BlockTime } from "./blocks.ts";
import { MAX_TRANSFERS } from "./transfers.ts";

/** Limits from docs/02 section 7. */
export { MAX_TRANSFERS } from "./transfers.ts";
export const MAX_RECIPIENTS = 100_000;

/** The blocks in [startBlock, endBlock). */
export type BlockWindow = { startBlock: bigint; endBlock: bigint };

export type SnapshotContext = {
  store: TransferStore;
  chainId: bigint;
  distributor: Address;
  epochId: bigint;
  policy: Policy;
  policyHash: Hex;
  periodStart: bigint;
  periodEnd: bigint;
  window: BlockWindow;
  pool: bigint;
};

/** Finds the blocks of a period. Throws BLOCK_NOT_FOUND while its end can still change. */
export async function findWindow(
  client: PublicClient,
  period: { start: bigint; end: bigint },
  safe: BlockTime,
): Promise<BlockWindow> {
  if (safe.timestamp < period.end) {
    throw new AzaraError("BLOCK_NOT_FOUND", `the period ends at ${period.end}, and the safe block is at ${safe.timestamp}`);
  }
  const startBlock = await firstBlockAtOrAfter(client, period.start);
  return { startBlock, endBlock: await firstBlockAtOrAfter(client, period.end) };
}

export async function buildLedgerInput(context: SnapshotContext): Promise<LedgerInput> {
  const { store, policy, window, policyHash, chainId, distributor, epochId, periodStart, periodEnd, pool } = context;
  const common = {
    chainId, distributor, epochId, policyHash, periodStart, periodEnd, ...window, pool,
    minAmount: BigInt(policy.minAmount),
  };
  if (policy.mode === "fixed-split") {
    const shares = policy.shares.map(({ account, share }) => ({ account, share: BigInt(share) }));
    return { ...common, mode: "fixed-split", shares };
  }
  const { token, exclude } = policy;
  return await store.read(async (view) => {
    const stored = await view.stored(token);
    if (stored === null || stored.next < window.endBlock) {
      throw new AzaraError("BLOCK_NOT_FOUND", `the transfers of ${token} are not read up to block ${window.endBlock} yet`);
    }
    const opening = [...(await balancesAt(view, token, window.startBlock))].map(([account, balance]) => ({ account, balance }));
    const transfers: Transfer[] = [];
    for await (const batch of view.transfers(token, window.startBlock, window.endBlock)) {
      for (const transfer of batch) transfers.push(transfer);
      if (transfers.length > MAX_TRANSFERS) {
        throw new AzaraError("CAPACITY_EXCEEDED", `more than ${MAX_TRANSFERS} transfers in one epoch`);
      }
    }
    return { ...common, mode: "holders-twab", token, exclude, opening, transfers };
  });
}
