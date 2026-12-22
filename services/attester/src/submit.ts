// One round of the attester: looks at every distributor that names it, and confirms or
// cancels what was proposed. When something is missing or an RPC fails, it does nothing,
// and the epoch goes stale, which costs nobody anything. See docs/06 section 6.
import { safeBlock } from "@azara/chain/blocks";
import type { BlockTime } from "@azara/chain/blocks";
import { readDistributor } from "@azara/chain/distributor";
import type { DistributorState, EpochOnChain } from "@azara/chain/distributor";
import type { Outbox, OutboxStore } from "@azara/chain/tx";
import { chunk, createOutboxStore } from "@azara/db";
import type { Tx } from "@azara/db";
import { knownDistributors, reviews } from "@azara/db/schema";
import type { ReviewCheck } from "@azara/db/schema";
import { AzaraError } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import type { Logger, Service } from "@azara/shared";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { encodeFunctionData } from "viem";
import { attestedBy, NotYet, readPolicy, review } from "./review.ts";
import type { Reviewer } from "./review.ts";

/** Reads that are made at the same moment share one request, and this many still fit into it. */
const READ_TOGETHER = 40;
const LONGEST_PAUSE_SECONDS = 120n;
/** What these compare comes from the stored transfers. When both pass, those are right. */
const ABOUT_TRANSFERS = ["A6", "A10"];

export type Attester = Reviewer & {
  outbox: Outbox;
  log: Logger;
  alert: Service<unknown>["alert"];
  /** When to look again at confirmed epochs that this service has no record of, by name. */
  later: Map<string, number>;
  /** Tokens to read again from the first block of the chain, wherever somebody says that they begin. */
  doubted: Set<Address>;
  /** The distributor that had its turn last. Empty before the first round. */
  lastServed: string;
};

type ReviewRow = typeof reviews.$inferSelect;
/** An epoch to look at, and the newest block that no longer changes. */
type Subject = { state: DistributorState; epoch: EpochOnChain; safe: BlockTime };

/** Returns the distributors that name this attester, as they are now, sorted by address. */
export async function readStates({ db, client, config, outbox, log }: Attester): Promise<DistributorState[]> {
  const known = await db
    .select({ address: knownDistributors.address })
    .from(knownDistributors)
    .where(inArray(knownDistributors.asset, config.assets.map(({ address }) => address)))
    .orderBy(asc(knownDistributors.address));
  const states: DistributorState[] = [];
  for (const part of chunk(known, READ_TOGETHER)) {
    // A new block for each part, because a public RPC forgets the state of a block after 13 seconds.
    const block = await client.getBlockNumber();
    const read = await Promise.allSettled(part.map(({ address }) => readDistributor(client, address, block)));
    read.forEach((result, i) => {
      if (result.status === "fulfilled") states.push(result.value);
      else log.warn({ err: result.reason as unknown, distributor: part[i]?.address }, "could not read a distributor");
    });
  }
  return states.filter(({ attester }) => attester === outbox.sender);
}

export async function attestRound(context: Attester, states: readonly DistributorState[], signal: AbortSignal): Promise<void> {
  const { client, config, outbox, log } = context;
  if (!(await outbox.pump(signal))) return; // the next transaction would need a nonce after that one
  const safe = await safeBlock(client, config.safeMode);
  const isOver = () => signal.aborted;
  // A round can run out of time, so the next one goes on behind the last distributor that had its turn.
  const next = Math.max(states.findIndex(({ address }) => address > context.lastServed), 0);
  for (const state of [...states.slice(next), ...states.slice(0, next)]) {
    if (isOver()) return;
    context.lastServed = state.address;
    const epoch = state.last;
    if (epoch === null) continue;
    const subject = { state, epoch, safe };
    try {
      if (epoch.status === "Proposed") await decide(context, subject, signal);
      else if (epoch.status === "Review" || epoch.status === "Open") await vouch(context, subject, signal);
    } catch (error) {
      const about = { distributor: state.address, epochId: epoch.id.toString() };
      if (isOver()) {
        log.info(about, "the time for this round is over, the next one goes on from here");
        return;
      }
      const isWaiting = error instanceof NotYet || (error instanceof AzaraError && error.code === "BLOCK_NOT_FOUND");
      // The publisher raises an alarm when this lasts too long, because it also sees when this service is down.
      if (isWaiting) log.info({ ...about, reason: error.message }, "no verdict yet");
      else log.warn({ err: error, ...about }, "could not check an epoch");
    }
  }
}

async function readReview({ db }: Attester, { state, epoch }: Subject): Promise<ReviewRow | null> {
  const [row] = await db
    .select()
    .from(reviews)
    .where(and(eq(reviews.distributor, state.address), eq(reviews.epochId, Number(epoch.id)), eq(reviews.dataHash, epoch.dataHash)));
  return row ?? null;
}

type NewReview = { attempt: number; verdict: ReviewRow["verdict"]; checks: ReviewCheck[] };

async function saveReview(tx: Tx | Attester["db"], { engine }: Attester, { state, epoch }: Subject, change: NewReview): Promise<void> {
  const values = { ...change, dataHash: epoch.dataHash, engineSha256: engine.sha256, checkedAt: sql`now()` };
  await tx
    .insert(reviews)
    .values({ distributor: state.address, epochId: Number(epoch.id), ...values })
    .onConflictDoUpdate({ target: [reviews.distributor, reviews.epochId], set: values });
}

/** Stores the verdict and the transaction that carries it out in one step, and sends it. */
async function conclude(
  context: Attester,
  subject: Subject,
  result: NewReview & { verdict: "attested" | "cancelled" },
  signal: AbortSignal,
): Promise<void> {
  const { db, outbox } = context;
  await db.transaction(async (tx) => {
    await saveReview(tx, context, subject, result);
    await carryOut(createOutboxStore(tx), context, subject, result.verdict);
  });
  await outbox.pump(signal);
}

/** Asks for the transaction that carries out a verdict. Asking again only matters after it failed. */
async function carryOut(store: OutboxStore, { outbox }: Attester, { state, epoch }: Subject, verdict: "attested" | "cancelled"): Promise<void> {
  const to = state.address;
  if (verdict === "attested") {
    const data = encodeFunctionData({ abi: distributorAbi, functionName: "attest", args: [epoch.id, epoch.root, epoch.dataHash] });
    await store.enqueue(outbox.sender, { purpose: `attest:${to}:${epoch.id}:${epoch.dataHash}`, to, data });
  } else {
    const data = encodeFunctionData({ abi: distributorAbi, functionName: "cancel", args: [epoch.id] });
    await store.enqueue(outbox.sender, { purpose: `cancel:${to}:${epoch.id}`, to, data });
  }
}

/** Reaches a verdict about a proposal, or waits. */
async function decide(context: Attester, subject: Subject, signal: AbortSignal): Promise<void> {
  const { db, store, finder, doubted, log, alert, outbox } = context;
  const { state, epoch, safe } = subject;
  const about = { distributor: state.address, epochId: epoch.id.toString() };
  const known = await readReview(context, subject);
  if (known !== null && known.verdict !== "rechecking") {
    // Decided before. If the transaction failed, it goes out again.
    await carryOut(createOutboxStore(db), context, subject, known.verdict);
    await outbox.pump(signal);
    return;
  }
  if (known?.attempt === 1) {
    const pause = state.staleAfter / 4n < LONGEST_PAUSE_SECONDS ? state.staleAfter / 4n : LONGEST_PAUSE_SECONDS;
    if (known.checkedAt.getTime() + Number(pause) * 1_000 > Date.now()) return;
    const policy = await readPolicy(db, epoch.policyHash);
    const isHistoryInDoubt = policy?.mode === "holders-twab" && known.checks.some(({ id, passed }) => !passed && ABOUT_TRANSFERS.includes(id));
    finder.forget();
    // Other distributors wait while a token is read again, so only do that for a reason.
    if (isHistoryInDoubt) {
      doubted.add(policy.token);
      await store.forget(policy.token);
    }
    await saveReview(db, context, subject, { attempt: 2, verdict: "rechecking", checks: known.checks });
    log.info(about, "checking an epoch again, from data that is read anew");
    if (isHistoryInDoubt) return; // the transfers have to be read first
  }

  const attempt = known === null ? 1 : 2;
  const result = await review(context, state, epoch, { withMoney: true, safe, signal });
  const failed = result.checks.filter(({ passed }) => !passed);
  if (result.verdict === "passed") {
    log.info(about, "every check passed, confirming the epoch");
    await conclude(context, subject, { attempt, verdict: "attested", checks: result.checks }, signal);
    return;
  }
  log.warn({ ...about, attempt, failed }, "an epoch did not pass every check");
  if (result.verdict === "in doubt" && attempt === 1) {
    await saveReview(db, context, subject, { attempt, verdict: "rechecking", checks: result.checks });
    return;
  }
  // First the alarm, because sending the transaction can fail.
  alert("ATTESTER_REJECTED", `epoch ${epoch.id} of ${state.address} failed ${failed.map(({ id }) => id).join(", ")}`, { ...about, failed });
  await conclude(context, subject, { attempt, verdict: "cancelled", checks: result.checks }, signal);
}

/**
 * Looks at an epoch that was confirmed without a record here. After a loss of data the
 * checks pass, and the record is written again. Otherwise somebody else has our key.
 */
async function vouch(context: Attester, subject: Subject, signal: AbortSignal): Promise<void> {
  const { db, outbox, later, alert } = context;
  const { state, epoch, safe } = subject;
  const name = `${state.address}:${epoch.id}`;
  if ((later.get(name) ?? 0) > Date.now()) return;
  const known = await readReview(context, subject);
  if (known?.verdict === "attested") return;
  later.set(name, Date.now() + 60_000); // in case something is still missing
  const result = await review(context, state, epoch, { withMoney: false, safe, signal });
  if (result.verdict === "passed") {
    await saveReview(db, context, subject, { attempt: known?.attempt ?? 1, verdict: "attested", checks: result.checks });
    return;
  }
  const attester = await attestedBy(context, state.address, epoch.id);
  if (attester === null) return; // the RPC doesn't find the event, so look again in a minute
  later.set(name, Infinity);
  if (attester !== outbox.sender) return; // the attester before this one
  const failed = result.checks.filter(({ passed }) => !passed).map(({ id }) => id);
  alert("UNEXPECTED_ATTESTATION", `epoch ${epoch.id} of ${state.address} was confirmed with our key, but not by us`, {
    distributor: state.address, epochId: epoch.id.toString(), failed,
  });
  if (epoch.status !== "Review") return; // too late to cancel
  await conclude(context, subject, { attempt: known?.attempt ?? 1, verdict: "cancelled", checks: result.checks }, signal);
}
