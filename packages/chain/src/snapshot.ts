// Turns chain data into the input of the engine. The publisher and the attester both
// use this, each with its own RPC and its own store. See docs/04 section 2.
import { AzaraError } from "@azara/protocol";
import type { Address, Hex, LedgerInput, Policy, Transfer } from "@azara/protocol";
import { balancesAt, requireHistory } from "./balances.ts";
import type { TransferStore, TransferView } from "./balances.ts";
import type { BlockFinder, BlockTime } from "./blocks.ts";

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
  /** The most transfers that one ledger lists. */
  maxTransfers: number;
};

/** Finds the blocks of a period. Throws BLOCK_NOT_FOUND while its end can still change. */
export async function findWindow(finder: BlockFinder, period: { start: bigint; end: bigint }, safe: BlockTime): Promise<BlockWindow> {
  if (safe.timestamp < period.end) {
    throw new AzaraError("BLOCK_NOT_FOUND", `the period ends at ${period.end}, and the safe block is at ${safe.timestamp}`);
  }
  finder.settle(safe);
  const startBlock = await finder.firstAtOrAfter(period.start);
  return { startBlock, endBlock: await finder.firstAtOrAfter(period.end) };
}

export type SpanContext = { store: TransferStore; finder: BlockFinder; maxTransfers: number };

/** How many of the periods that are `over` one epoch covers. */
export type Coverage = { covered: bigint; over: bigint };
export type Span = Coverage & { periodEnd: bigint; window: BlockWindow };

async function fits(view: TransferView, token: Address, { startBlock, endBlock }: BlockWindow, maxTransfers: number): Promise<boolean> {
  await requireHistory(view, token, startBlock, endBlock);
  return (await view.count(token, startBlock, endBlock)) <= maxTransfers;
}

/** Whether one ledger can list every transfer in a window. */
export async function fitsLedger({ store, maxTransfers }: Omit<SpanContext, "finder">, token: Address, window: BlockWindow): Promise<boolean> {
  return await store.read((view) => fits(view, token, window, maxTransfers));
}

/**
 * Finds what the next epoch covers. That is every period that is over, unless their transfers
 * don't fit into one ledger. Then it is as many periods as fit, and the epochs after it cover
 * the rest. Throws CAPACITY_EXCEEDED when not even one period fits.
 */
export async function findSpan(
  context: SpanContext,
  { policy, periodStart, over }: { policy: Policy; periodStart: bigint; over: bigint },
  safe: BlockTime,
): Promise<Span> {
  const { finder, maxTransfers } = context;
  const spanOf = async (covered: bigint): Promise<Span> => {
    const periodEnd = periodStart + covered * BigInt(policy.periodSeconds);
    return { periodEnd, window: await findWindow(finder, { start: periodStart, end: periodEnd }, safe), covered, over };
  };
  const whole = await spanOf(over);
  if (policy.mode === "fixed-split" || (await fitsLedger(context, policy.token, whole.window))) return whole;
  let longest: Span | null = null;
  let [fitting, tooMany] = [0n, over];
  while (tooMany - fitting > 1n) {
    const span = await spanOf((fitting + tooMany) / 2n);
    if (await fitsLedger(context, policy.token, span.window)) {
      longest = span;
      fitting = span.covered;
    } else tooMany = span.covered;
  }
  if (longest === null) throw new AzaraError("CAPACITY_EXCEEDED", `one period has more than ${maxTransfers} transfers of ${policy.token}`);
  return longest;
}

/**
 * What an epoch pays out of the funds. When it covers only some of the periods that are over,
 * that is the same part of the funds, or the minimum pool if that is more. Otherwise those who
 * held the token early on would also get what belongs to the others, and anybody could bring
 * that about with many small transfers.
 */
export function partOf(funds: bigint, { covered, over }: Coverage, minPool: bigint): bigint {
  if (covered >= over) return funds;
  const part = (funds * covered) / over;
  const least = minPool < funds ? minPool : funds;
  return part > least ? part : least;
}

export async function buildLedgerInput(context: SnapshotContext): Promise<LedgerInput> {
  const { store, policy, window, policyHash, chainId, distributor, epochId, periodStart, periodEnd, pool, maxTransfers } = context;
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
    if (!(await fits(view, token, window, maxTransfers))) throw new AzaraError("CAPACITY_EXCEEDED", `more than ${maxTransfers} transfers in one epoch`);
    const opening = [...(await balancesAt(view, token, window.startBlock))].map(([account, balance]) => ({ account, balance }));
    const transfers: Transfer[] = [];
    for await (const batch of view.transfers(token, window.startBlock, window.endBlock)) {
      for (const transfer of batch) transfers.push(transfer);
    }
    return { ...common, mode: "holders-twab", token, exclude, opening, transfers };
  });
}
