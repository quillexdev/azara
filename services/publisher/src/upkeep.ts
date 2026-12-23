// What keeps distributors going besides new epochs: closing old ones, moving the revenue
// that waits in splitters, and building ledgers again that the database has lost.
import { HistoryGone } from "@azara/chain/balances";
import type { BlockTime } from "@azara/chain/blocks";
import { maxPoolOf } from "@azara/chain/config";
import { lastCall } from "@azara/chain/distributor";
import { reconcileLedger } from "@azara/chain/reconcile";
import { ask } from "@azara/chain/strangers";
import { decodeNumber } from "@azara/chain/token";
import type { Rounds } from "@azara/chain/turns";
import { chunk, createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { distributors, epochs, factories, outboxTxs, payouts, reviews, splitters } from "@azara/db/schema";
import { AzaraError, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi, splitterAbi } from "@azara/protocol/abi";
import { and, asc, eq, exists, gt, inArray, lt, lte, ne, notExists, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { encodeFunctionData } from "viem";
import { computeOrder } from "./build.ts";
import type { BuiltEpoch } from "./build.ts";
import { isCancelledWithout, packLedger, readJob, readPolicy, removeLedger, saveJob, servedBy, storeLedger } from "./jobs.ts";
import type { EpochOrder } from "./plan.ts";
import { cancelEpoch, proposalOf } from "./submit.ts";
import type { Publisher } from "./submit.ts";

const HOUR = 3_600_000;
const DAY_SECONDS = 86_400n;
const CLOSED_PER_ROUND = 20;
/** More than a release has ever used, with room for the cost of its data. */
const RELEASE_GAS = 200_000n;
/** Splitters are emptied when the distributor gets at least this many times what that costs. */
const WORTH = 10n;
/**
 * Anybody can create splitters, and nothing is proposed while they are emptied. So there is a limit for
 * each slot, or a stranger with thousands of them could stop all epochs and use up the gas.
 */
const RELEASED_PER_SLOT = 20;
/** So many splitters say in one request what they hold. */
const ASKED_AT_ONCE = 250;
const BPS = 10_000n;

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

/**
 * Sends the revenue in splitters on, when it is worth the gas. `slot` allows one release per splitter and
 * slot. Throws when the RPC fails, because that doesn't mean that they are empty. One that doesn't answer,
 * for example because its asset doesn't, keeps no other one waiting.
 */
export async function releaseSplitters(context: Publisher, rounds: Rounds, slot: bigint, signal: AbortSignal): Promise<void> {
  const { db, client, outbox } = context;
  const rows = await db
    .select({ address: splitters.address, shareBps: splitters.shareBps, asset: distributors.asset })
    .from(splitters)
    .innerJoin(distributors, eq(distributors.address, splitters.distributor))
    .where(servedByUs(context))
    .orderBy(asc(splitters.address));
  if (rows.length === 0) return;
  const question = encodeFunctionData({ abi: splitterAbi, functionName: "pending" });
  const pending: (bigint | null)[] = [];
  for (const part of chunk(rows, ASKED_AT_ONCE)) {
    pending.push(...(await ask(client, part.map(({ address }) => ({ to: address, data: question })))).map(decodeNumber));
  }
  const cost = RELEASE_GAS * (await client.getGasPrice());
  const due = rows.flatMap(({ address, asset, shareBps }, i) => {
    // The rest belongs to the beneficiary, who can release it as well.
    const share = inEther(context, asset, ((pending[i] ?? 0n) * BigInt(shareBps)) / BPS);
    return share > 0n && share >= WORTH * cost ? [{ address, share }] : [];
  });
  let released = 0;
  for (const { address } of rounds.over(due, ({ share }) => share, signal)) {
    const data = encodeFunctionData({ abi: splitterAbi, functionName: "release" });
    await outbox.enqueue({ purpose: `release:${address}:${slot}`, to: address, data });
    released += 1;
    if (released === RELEASED_PER_SLOT) return; // the others get their turn in the next slots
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

/**
 * Raises an alarm about epochs of the last day that somebody else has cancelled with one of Azara's keys. That
 * takes nothing from anybody, but it holds up every payout. Without a record from before such a cancellation, the
 * records themselves may be what was lost.
 */
export async function checkCancellations({ db, outbox, alert }: Publisher, now: bigint): Promise<void> {
  const [one, cancelledAt] = [{ one: sql`1` }, sql`to_timestamp(${epochs.cancelledAt})`];
  const olderSent = db.select(one).from(outboxTxs).where(and(eq(outboxTxs.sender, outbox.sender), lt(outboxTxs.createdAt, cancelledAt)));
  const olderReview = db.select(one).from(reviews).where(lt(reviews.checkedAt, cancelledAt));
  const rejected = db.select(one).from(reviews).where(and(
    eq(reviews.distributor, epochs.distributor), eq(reviews.epochId, epochs.id), eq(reviews.verdict, "cancelled"),
  ));
  const isByAttester = and(eq(epochs.cancelledAs, "attester"), inArray(epochs.cancelledBy, db.select({ address: factories.attester }).from(factories)));
  const look = async (whose: string, isStrange: SQL | undefined) => {
    const found = await db
      .select({ distributor: epochs.distributor, epochId: epochs.id, txHash: epochs.cancelTx })
      .from(epochs)
      .where(and(eq(epochs.publisher, outbox.sender), gt(epochs.cancelledAt, now - DAY_SECONDS), isStrange))
      .orderBy(asc(epochs.cancelledAt));
    // One for each distributor, or a thief could fill the channel with them.
    for (const [distributor, cancelled] of Map.groupBy(found, (epoch) => epoch.distributor)) {
      alert("UNEXPECTED_CANCELLATION", `somebody else has cancelled epochs of ${distributor} with the key of the ${whose}`, { distributor, cancelled });
    }
  };
  await look("publisher", and(isCancelledWithout(db, outbox.sender), exists(olderSent)));
  await look("attester", and(isByAttester, notExists(rejected), exists(olderReview)));
}

export type Strangers = {
  /** When to look again at epochs that Azara can't account for yet, by name. Infinity stands for those that are disowned. */
  later: Map<string, number>;
  /** Tokens that were read again from the start for such an epoch. Once has to be enough. */
  readAgain: Set<Address>;
};

/** An epoch of our key, and what is known about it here. */
type Subject = {
  epoch: EpochRow;
  reviewPeriod: bigint;
  /** Whether the outbox has sent the transaction that proposed it. */
  isSent: boolean;
  /** Whether its payouts are there, or were removed on purpose. */
  isStored: boolean;
};

const isSentBy = (db: Db, sender: Address) => {
  const record = db.select({ one: sql`1` }).from(outboxTxs).where(and(eq(outboxTxs.txHash, epochs.proposeTx), eq(outboxTxs.sender, sender)));
  return sql<boolean>`${exists(record)}`;
};
const isStoredIn = (db: Db) => sql<boolean>`(${exists(payoutsOf(db))} or ${isReplaced(db)})`;

/**
 * Looks at epochs that our key proposed, but that the outbox or the payouts know nothing about. After a
 * loss of data they are built again from the chain. One that can't be reproduced is not ours, which
 * means that somebody else has the key.
 */
export async function checkProposals(context: Publisher, strangers: Strangers, now: BlockTime, signal: AbortSignal): Promise<void> {
  const { db, outbox, log } = context;
  const { later } = strangers;
  const [sent, stored] = [isSentBy(db, outbox.sender), isStoredIn(db)];
  const subjects: Subject[] = await db
    .select({ epoch: epochs, reviewPeriod: distributors.reviewPeriod, isSent: sent, isStored: stored })
    .from(epochs)
    .innerJoin(distributors, eq(distributors.address, epochs.distributor))
    .where(and(eq(epochs.publisher, outbox.sender), sql`not (${sent} and ${stored})`))
    .orderBy(asc(epochs.proposedBlock));
  for (const subject of subjects) {
    signal.throwIfAborted();
    const { epoch } = subject;
    const name = `${epoch.distributor}:${epoch.id}:${epoch.dataHash}`;
    const next = later.get(name) ?? 0;
    // Once people can claim, nobody can stop it any more.
    const isOutOfTime = isUnderReview(epoch, now) && now.timestamp >= lastCall({ claimableAt: epoch.claimableAt ?? 0n, reviewPeriod: subject.reviewPeriod });
    if (next === Infinity) {
      await stopDisowned(context, epoch, now);
      continue;
    }
    if (next > Date.now() && !isOutOfTime) continue;
    let again: number | null;
    try {
      again = await recover(context, strangers.readAgain, subject, now);
    } catch (error) {
      if (signal.aborted) throw error;
      log.warn({ err: error, distributor: epoch.distributor, epochId: epoch.id }, "could not build an epoch again");
      again = HOUR / 6;
    }
    if (again !== null && again !== Infinity && isOutOfTime) again = await disown(context, subject, "there was no time left to check it");
    if (again === null) later.delete(name);
    else later.set(name, Date.now() + again);
    if (again === Infinity) await stopDisowned(context, epoch, now);
  }
}

const isUnderReview = ({ status, claimableAt }: EpochRow, now: BlockTime) => status === "review" && (claimableAt ?? 0n) > now.timestamp;

/** Raises the alarm about an epoch that nobody here can reproduce. There is nothing more to find out about it then. */
async function disown(context: Publisher, { epoch, isSent }: Subject, reason: string): Promise<number> {
  const { alert } = context;
  const { distributor, id, status, proposeTx: txHash, dataHash } = epoch;
  const about = { distributor, epochId: id, txHash, dataHash, reason };
  if (isSent) {
    if (status === "cancelled") return Infinity; // nobody needs it any more
    alert("RECOMPUTE_MISMATCH", `the ledger of epoch ${id} of ${distributor} is lost, and can't be computed again`, about);
  } else {
    if (status === "cancelled" && !(await hasOlderRecord(context, epoch))) return Infinity;
    alert("UNEXPECTED_PROPOSAL", `nothing shows that we proposed epoch ${id} of ${distributor}, although our key did`, about);
  }
  return Infinity;
}

/**
 * Cancels a disowned epoch while that is possible, because the wrong people could claim from it, or nobody
 * at all. Every round asks for that until the epoch is cancelled: the database can refuse to store the
 * transaction, and the transaction can fail. One that is on its way already stays as it is.
 */
async function stopDisowned(context: Publisher, epoch: EpochRow, now: BlockTime): Promise<void> {
  const { distributor, id, status } = epoch;
  if (status !== "proposed" && !isUnderReview(epoch, now)) return;
  try {
    await cancelEpoch(context, distributor, BigInt(id));
  } catch (error) {
    context.log.warn({ err: error, distributor, epochId: id }, "could not store the cancellation of an epoch");
  }
}

/** Whether the outbox knows anything from before the epoch was proposed. Otherwise the outbox itself may be what was lost. */
async function hasOlderRecord({ db, outbox }: Publisher, { proposedAt }: EpochRow): Promise<boolean> {
  const [older] = await db
    .select({ id: outboxTxs.id })
    .from(outboxTxs)
    .where(and(eq(outboxTxs.sender, outbox.sender), lt(outboxTxs.createdAt, new Date(Number(proposedAt) * 1_000))))
    .limit(1);
  return older !== undefined;
}

/** Returns after how many milliseconds to look again, or null when everything about the epoch is known again. */
async function recover(context: Publisher, readAgain: Set<Address>, subject: Subject, now: BlockTime): Promise<number | null> {
  const { db, client, config, log } = context;
  const { epoch, isSent, isStored } = subject;
  const { distributor, policyHash, periodStart, periodEnd, startBlock, endBlock, pool, dataHash } = epoch;
  const policy = await readPolicy(db, policyHash);
  // We never propose anything without the rules for it, but they can have been lost together with the ledger or the outbox.
  if (policy === null) {
    const isStrange = !isSent && (await hasOlderRecord(context, epoch));
    return isStrange ? await disown(context, subject, "nobody has published its policy") : HOUR;
  }
  const order: EpochOrder = { distributor, epochId: BigInt(epoch.id), policy, policyHash, periodStart, periodEnd, pool };
  const store = createTransferStore(db);
  /** Has the indexer read the token anew, but only once, because others wait for it meanwhile. */
  const startOver = async (reason: string) => {
    if (epoch.status === "cancelled" || policy.mode !== "holders-twab" || readAgain.has(policy.token)) return await disown(context, subject, reason);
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
    if (error instanceof HistoryGone || error.code === "RECONCILIATION_FAILED") return await startOver(error.message);
    // We would never have proposed an epoch that can't be computed, for example because it is too large.
  }

  if (built !== null && built.result.dataHash === dataHash) {
    // The same ledger always leads to the same payouts, so anything else was made up.
    const { root, total, payouts: found } = built.result;
    if (root !== epoch.root || total !== epoch.total || BigInt(found.length) !== epoch.recipients) {
      return await disown(context, subject, "its root, total or number of recipients doesn't follow from its ledger");
    }
    await restore(context, subject, order, built, now);
    log.info({ distributor, epochId: epoch.id, isSent, isStored }, "found out again what was lost about an epoch");
    return null;
  }
  // Before anybody is blamed, make sure that our own copy of the transfers is right.
  if (built?.input.mode === "holders-twab" && !(await reconcileLedger({ client, store }, built.input, dataHash)).ok) {
    return await startOver("the transfers of its token don't add up");
  }
  return await disown(context, subject, "its ledger is another one than ours for the same period");
}

/** Writes down again what was lost about an epoch of ours. */
async function restore(context: Publisher, { epoch, isSent, isStored }: Subject, order: EpochOrder, built: BuiltEpoch, now: BlockTime): Promise<void> {
  const { db, outbox } = context;
  const { distributor, periodStart, periodEnd } = order;
  const packed = await packLedger(built);
  const isDone = epoch.status === "closed" || (epoch.status === "review" && !isUnderReview(epoch, now));
  await db.transaction(async (tx) => {
    if (!isStored) {
      await storeLedger(tx, { distributor, epochId: epoch.id }, packed, built);
      if (epoch.status !== "cancelled") {
        const key = { distributor, periodStart };
        await saveJob(tx, key, await readJob(tx, key), { state: isDone ? "done" : "proposed", epochId: epoch.id, periodEnd, dataHash: epoch.dataHash });
      }
    }
    if (!isSent) {
      const { purpose, to, data } = proposalOf(context, order, built);
      const mined = { sender: outbox.sender, toAddress: to, data, status: "confirmed", txHash: epoch.proposeTx, error: null } as const;
      await tx.insert(outboxTxs).values({ purpose, ...mined }).onConflictDoUpdate({ target: outboxTxs.purpose, set: { ...mined, updatedAt: sql`now()` } });
    }
  });
}
