// What keeps distributors going besides new epochs: closing old ones, moving the revenue
// that waits in splitters, and building ledgers again that the database has lost.
import { HistoryGone } from "@azara/chain/balances";
import type { BlockTime } from "@azara/chain/blocks";
import { maxPoolOf } from "@azara/chain/config";
import { reconcileLedger } from "@azara/chain/reconcile";
import { createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { distributors, epochs, payouts, splitters } from "@azara/db/schema";
import { AzaraError, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi, splitterAbi } from "@azara/protocol/abi";
import { and, asc, eq, exists, gt, lte, ne, not, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { encodeFunctionData } from "viem";
import { computeOrder } from "./build.ts";
import type { BuiltEpoch } from "./build.ts";
import { packLedger, readPolicy, removeLedger, saveJob, servedBy, storeLedger } from "./jobs.ts";
import type { EpochOrder } from "./plan.ts";
import { cancelEpoch } from "./submit.ts";
import type { Publisher } from "./submit.ts";

const HOUR = 3_600_000;
const CLOSED_PER_ROUND = 20;
/** More than a release has ever used, with room for the cost of its data. */
const RELEASE_GAS = 200_000n;
/** Splitters are emptied when they hold at least this many times what that costs. */
const WORTH = 10n;

const servedByUs = ({ outbox, config }: Publisher) => servedBy(outbox.sender, config.assets.map(({ address }) => address));

/** Ends epochs whose claim window is over. What nobody claimed pays for a later epoch. */
export async function closeEnded(context: Publisher, now: bigint): Promise<void> {
  const { db, outbox } = context;
  const ended = await db
    .select({ distributor: epochs.distributor, id: epochs.id })
    .from(epochs)
    .innerJoin(distributors, eq(distributors.address, epochs.distributor))
    .where(and(servedByUs(context), eq(epochs.status, "review"), lte(epochs.expiresAt, now)))
    .orderBy(asc(epochs.expiresAt))
    .limit(CLOSED_PER_ROUND);
  for (const { distributor, id } of ended) {
    const data = encodeFunctionData({ abi: distributorAbi, functionName: "close", args: [BigInt(id)] });
    await outbox.enqueue({ purpose: `close:${distributor}:${id}`, to: distributor, data });
  }
}

/** Sends the revenue in splitters on, when it is worth the gas. `slot` allows one release per splitter and slot. */
export async function releaseSplitters(context: Publisher, slot: bigint): Promise<void> {
  const { db, client, outbox } = context;
  const rows = await db
    .select({ address: splitters.address, asset: distributors.asset })
    .from(splitters)
    .innerJoin(distributors, eq(distributors.address, splitters.distributor))
    .where(servedByUs(context))
    .orderBy(asc(splitters.address));
  if (rows.length === 0) return;
  const pending = await client.multicall({
    contracts: rows.map(({ address }) => ({ abi: splitterAbi, address, functionName: "pending" }) as const),
  });
  const cost = RELEASE_GAS * (await client.getGasPrice());
  for (const [i, { address, asset }] of rows.entries()) {
    const waiting = pending[i]?.result ?? 0n;
    if (waiting === 0n || inEther(context, asset, waiting) < WORTH * cost) continue;
    const data = encodeFunctionData({ abi: splitterAbi, functionName: "release" });
    await outbox.enqueue({ purpose: `release:${address}:${slot}`, to: address, data });
  }
}

/** A rough value in wei. The limits per epoch stand for the same value in every asset. */
function inEther({ config }: Publisher, asset: Address, amount: bigint): bigint {
  const [ether, same] = [maxPoolOf(config, ZERO_ADDRESS), maxPoolOf(config, asset)];
  return ether === 0n || same === 0n ? amount : (amount * ether) / same;
}

type EpochRow = typeof epochs.$inferSelect;

const payoutsOf = (db: Db) =>
  db
    .select({ one: sql`1` })
    .from(payouts)
    .where(and(eq(payouts.distributor, epochs.distributor), eq(payouts.epochId, epochs.id), eq(payouts.dataHash, epochs.dataHash)));

/** Cancelled, while its period has a newer epoch. What the attester has rejected stays, because somebody has to look at it. */
function isReplaced(db: Db) {
  const newer = alias(epochs, "newer");
  const next = db
    .select({ one: sql`1` })
    .from(newer)
    .where(and(eq(newer.distributor, epochs.distributor), eq(newer.periodStart, epochs.periodStart), gt(newer.id, epochs.id)));
  return sql`(${and(eq(epochs.status, "cancelled"), ne(epochs.cancelledAs, "attester"), exists(next))})`;
}

/**
 * An issuer can cancel and ask again as often as they like, and every new epoch gets payouts and a
 * ledger of its own. Those of the cancelled ones go, or one issuer could fill the disk of everybody.
 */
export async function removeReplaced({ db, log }: Pick<Publisher, "db" | "log">): Promise<void> {
  const replaced = await db
    .select({ distributor: epochs.distributor, epochId: epochs.id, dataHash: epochs.dataHash })
    .from(epochs)
    .where(and(isReplaced(db), exists(payoutsOf(db))));
  for (const epoch of replaced) {
    await db.transaction((tx) => removeLedger(tx, epoch));
    log.info({ distributor: epoch.distributor, epochId: epoch.epochId }, "removed the ledger of a cancelled epoch that has a successor");
  }
}

export type Strangers = {
  /** When to look again at epochs that Azara has no payouts for, by name. */
  later: Map<string, number>;
  /** Tokens that were read again from the start for such an epoch. Once has to be enough. */
  readAgain: Set<Address>;
};

/**
 * Looks at epochs that our key proposed and that Azara has no payouts for. After a loss of
 * data they are built again from the chain. One that can't be reproduced is not ours, which
 * means that somebody else has the key.
 */
export async function checkProposals(context: Publisher, strangers: Strangers, now: BlockTime, signal: AbortSignal): Promise<void> {
  const { db, log } = context;
  const unknown = await db
    .select()
    .from(epochs)
    .where(and(eq(epochs.publisher, context.outbox.sender), notExists(payoutsOf(db)), not(isReplaced(db))))
    .orderBy(asc(epochs.proposedBlock));
  for (const epoch of unknown) {
    signal.throwIfAborted();
    const name = `${epoch.distributor}:${epoch.id}:${epoch.dataHash}`;
    if ((strangers.later.get(name) ?? 0) > Date.now()) continue;
    try {
      const again = await recover(context, strangers.readAgain, epoch, now);
      if (again === null) strangers.later.delete(name);
      else strangers.later.set(name, Date.now() + again);
    } catch (error) {
      if (signal.aborted) throw error;
      log.warn({ err: error, distributor: epoch.distributor, epochId: epoch.id }, "could not build an epoch again");
      strangers.later.set(name, Date.now() + HOUR / 6);
    }
  }
}

/** Returns after how many milliseconds to look again, or null when the ledger is back. */
async function recover(context: Publisher, readAgain: Set<Address>, epoch: EpochRow, now: BlockTime): Promise<number | null> {
  const { db, client, config, log, alert } = context;
  const { distributor, policyHash, periodStart, periodEnd, startBlock, endBlock, pool, dataHash } = epoch;
  const policy = await readPolicy(db, policyHash);
  if (policy === null) return HOUR;
  const order: EpochOrder = { distributor, epochId: BigInt(epoch.id), policy, policyHash, periodStart, periodEnd, pool };
  const store = createTransferStore(db);
  /** Has the indexer read the token anew, but only once, because others wait for it meanwhile. */
  const startOver = async () => {
    if (epoch.status === "cancelled") return Infinity;
    if (policy.mode !== "holders-twab" || readAgain.has(policy.token)) {
      const message = `the ledger of epoch ${epoch.id} of ${distributor} is lost, and can't be computed again`;
      alert("RECOMPUTE_MISMATCH", message, { distributor, epochId: epoch.id, dataHash });
      return Infinity;
    }
    readAgain.add(policy.token);
    await store.forget(policy.token);
    return HOUR / 12;
  };
  let built: BuiltEpoch | null = null;
  try {
    // Nobody can have computed anything from blocks that don't exist yet.
    if (endBlock <= now.number) {
      const { chainId, maxTransfers } = config;
      built = await computeOrder({ store, chainId, maxTransfers }, order, { startBlock, endBlock });
    }
  } catch (error) {
    if (!(error instanceof AzaraError)) throw error;
    if (error.code === "BLOCK_NOT_FOUND") return 0; // the indexer is still reading
    if (error instanceof HistoryGone || error.code === "RECONCILIATION_FAILED") return await startOver();
    // We would never have proposed an epoch that can't be computed, for example because it is too large.
  }

  if (built !== null && built.result.dataHash === dataHash) {
    const packed = await packLedger(built);
    const isDone = epoch.status === "closed" || (epoch.claimableAt !== null && epoch.claimableAt <= now.timestamp);
    await db.transaction(async (tx) => {
      await storeLedger(tx, { distributor, epochId: epoch.id }, packed, built);
      if (epoch.status === "cancelled") return;
      await saveJob(tx, { distributor, periodStart }, { state: isDone ? "done" : "proposed", epochId: epoch.id, periodEnd, dataHash });
    });
    log.info({ distributor, epochId: epoch.id }, "built a lost ledger again");
    return null;
  }
  if (epoch.status === "cancelled") return Infinity;
  // Before anybody is blamed, make sure that our own copy of the transfers is right.
  if (built?.input.mode === "holders-twab" && !(await reconcileLedger({ client, store }, built.input, dataHash)).ok) return await startOver();
  alert("UNEXPECTED_PROPOSAL", `epoch ${epoch.id} of ${distributor} was proposed with our key, but not by us`, {
    distributor, epochId: epoch.id, txHash: epoch.proposeTx,
  });
  if (epoch.status === "proposed" || (epoch.claimableAt ?? 0n) > now.timestamp) await cancelEpoch(context, distributor, order.epochId);
  return Infinity;
}
