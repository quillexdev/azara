// One round of the attester: looks at every distributor that names it, and confirms or
// cancels what was proposed. When something is missing or an RPC fails, it does nothing,
// and the epoch goes stale, which costs nobody anything. See docs/06 section 6.
import { blockTime, safeBlock } from "@azara/chain/blocks";
import type { BlockTime } from "@azara/chain/blocks";
import { weighAmount } from "@azara/chain/config";
import { lastCall, readDistributor } from "@azara/chain/distributor";
import type { DistributorState, EpochOnChain } from "@azara/chain/distributor";
import { readLogs } from "@azara/chain/logs";
import type { Rounds } from "@azara/chain/turns";
import type { Outbox, OutboxTx, TxIntent } from "@azara/chain/tx";
import { chunk, createOutboxStore } from "@azara/db";
import type { Tx } from "@azara/db";
import { knownDistributors, reviews } from "@azara/db/schema";
import type { ReviewCheck } from "@azara/db/schema";
import { AzaraError } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { reasonOf } from "@azara/shared";
import type { Logger, Service } from "@azara/shared";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, keccak256, parseAbiParameters } from "viem";
import { NotYet, readPolicy, review } from "./review.ts";
import type { Review, Reviewer } from "./review.ts";

/** Reads that are made at the same moment share one request, and this many still fit into it. */
const READ_TOGETHER = 40;
const LONGEST_PAUSE_SECONDS = 120n;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const WEEK = 604_800n;
/** What these compare comes from the stored transfers. When both pass, those are right. */
const ABOUT_TRANSFERS = ["A6", "A10"];
const [ATTESTED] = encodeEventTopics({ abi: distributorAbi, eventName: "EpochAttested" });
const [ROLES_APPLIED] = encodeEventTopics({ abi: distributorAbi, eventName: "RolesApplied" });

export type Attester = Reviewer & {
  outbox: Outbox;
  log: Logger;
  alert: Service<unknown>["alert"];
  /** For each distributor, the call that this process has decided on last. It signs no other. */
  decided: Map<Address, Hex>;
  /** Since when it knows confirmed epochs that it has no record of, by name, and when to look at each again. */
  strange: Map<string, { since: number; next: number }>;
  /** Tokens to read again from the first block of the chain, wherever somebody says that they begin. */
  doubted: Set<Address>;
  rounds: Rounds;
};

/** A distributor that names this attester, and since when, as a block time. Zero when it has never been seen with another one. */
export type OwnDistributor = DistributorState & { oursSince: bigint };

type ReviewRow = typeof reviews.$inferSelect;
/** An epoch to look at, the newest block that no longer changes, and what time it is on the chain. */
type Subject = { address: Address; state: OwnDistributor; epoch: EpochOnChain; safe: BlockTime; now: () => bigint };

/** Returns the distributors that name this attester, as they are now, sorted by address. */
export async function readStates({ db, client, config, outbox, log }: Attester): Promise<OwnDistributor[]> {
  const known = await db
    .select({ address: knownDistributors.address, oursSince: knownDistributors.oursSince })
    .from(knownDistributors)
    .where(inArray(knownDistributors.asset, config.assets.map(({ address }) => address)))
    .orderBy(asc(knownDistributors.address));
  const states: OwnDistributor[] = [];
  for (const part of chunk(known, READ_TOGETHER)) {
    // A new block for each part, because a public RPC forgets the state of a block after 13 seconds.
    const { number, timestamp } = await blockTime(client, "latest");
    const read = await Promise.allSettled(part.map(async (row) => ({ row, state: await readDistributor(client, row.address, number) })));
    for (const [i, result] of read.entries()) {
      if (result.status === "rejected") {
        log.warn({ err: result.reason as unknown, distributor: part[i]?.address }, "could not read a distributor");
        continue;
      }
      const { row, state } = result.value;
      // Null stands for a distributor that names somebody else.
      const oursSince = state.attester === outbox.sender ? (row.oursSince ?? timestamp) : null;
      if (oursSince !== row.oursSince) await db.update(knownDistributors).set({ oursSince }).where(eq(knownDistributors.address, row.address));
      if (oursSince !== null) states.push({ ...state, oursSince });
    }
  }
  return states;
}

/** An epoch that waits for a verdict, or one that somebody has confirmed. */
const needsALook = ({ status, claimableAt }: EpochOnChain) =>
  status === "Proposed" || status === "Review" || status === "Open" || (status === "Cancelled" && claimableAt > 0n);

export async function attestRound(context: Attester, states: readonly OwnDistributor[], signal: AbortSignal): Promise<void> {
  const { client, config, outbox, rounds, log } = context;
  if (!(await outbox.pump(signal))) return; // the next transaction would need a nonce after that one
  const safe = await safeBlock(client, config.safeMode);
  const [{ timestamp }, startedAt] = [await blockTime(client, "latest"), Date.now()];
  const now = () => timestamp + BigInt(Math.floor((Date.now() - startedAt) / 1_000)); // a round can take long
  const isOver = () => signal.aborted;
  const subjects = states.flatMap((state): Subject[] =>
    state.last === null || !needsALook(state.last) ? [] : [{ address: state.address, state, epoch: state.last, safe, now }]);
  for (const subject of rounds.over(subjects, ({ state, epoch }) => weighAmount(config, state.asset, epoch.total), signal)) {
    const { state, epoch } = subject;
    try {
      if (epoch.status === "Proposed") await decide(context, subject, signal);
      else await vouch(context, subject, signal);
    } catch (error) {
      const about = { distributor: state.address, epochId: epoch.id.toString() };
      if (isOver()) {
        log.info(about, "the time for this round is over, the next one goes on from here");
        return;
      }
      // The publisher raises an alarm when this lasts too long, because it also sees when this service is down.
      if (isWaiting(error)) log.info({ ...about, reason: error.message }, "no verdict yet");
      else log.warn({ err: error, ...about }, "could not check an epoch");
    }
  }
}

/** Whether something that a check needs is only not there yet. */
const isWaiting = (error: unknown): error is Error =>
  error instanceof NotYet || (error instanceof AzaraError && error.code === "BLOCK_NOT_FOUND");

const STORED = parseAbiParameters("bytes32 root, bytes32 dataHash, bytes32 policyHash, uint256 total, uint64 periodStart, uint64 periodEnd, uint64 proposedAt");

/**
 * Tells one proposal from every other. After a reorganisation, the same epoch can come back with the
 * same ledger and another root or total, and no older verdict may count for that.
 */
export const nameOf = ({ root, dataHash, policyHash, total, periodStart, periodEnd, proposedAt }: EpochOnChain): Hex =>
  keccak256(encodeAbiParameters(STORED, [root, dataHash, policyHash, total, periodStart, periodEnd, proposedAt]));

/** The verdict about exactly this proposal, if there is one. */
async function readReview({ db }: Attester, { state, epoch }: Subject): Promise<ReviewRow | null> {
  const [row] = await db
    .select()
    .from(reviews)
    .where(and(eq(reviews.distributor, state.address), eq(reviews.epochId, Number(epoch.id)), eq(reviews.proposal, nameOf(epoch))));
  return row ?? null;
}

type NewReview = { attempt: number; verdict: ReviewRow["verdict"]; checks: ReviewCheck[] };

async function saveReview(tx: Tx | Attester["db"], { engine }: Attester, { state, epoch }: Subject, change: NewReview): Promise<void> {
  const values = { ...change, dataHash: epoch.dataHash, proposal: nameOf(epoch), engineSha256: engine.sha256, checkedAt: sql`now()` };
  await tx
    .insert(reviews)
    .values({ distributor: state.address, epochId: Number(epoch.id), ...values })
    .onConflictDoUpdate({ target: [reviews.distributor, reviews.epochId], set: values });
}

type Verdict = "attested" | "cancelled";

/** The transaction that carries out a verdict. */
function carryingOut({ state: { address: to }, epoch }: Subject, verdict: Verdict): TxIntent & { to: Address } {
  if (verdict === "cancelled") {
    const data = encodeFunctionData({ abi: distributorAbi, functionName: "cancel", args: [epoch.id] });
    return { purpose: `cancel:${to}:${epoch.id}`, to, data };
  }
  const data = encodeFunctionData({ abi: distributorAbi, functionName: "attest", args: [epoch.id, epoch.root, epoch.dataHash] });
  return { purpose: `attest:${to}:${epoch.id}:${epoch.dataHash}`, to, data };
}

/**
 * Why a transaction must not be signed. Null when it may. Somebody else could write into this database,
 * so what stands there is no reason to use the key: only what this very process has decided counts.
 */
export function refuse({ decided }: Pick<Attester, "decided">, { to, data, value }: Pick<OutboxTx, "to" | "data" | "value">): string | null {
  return to !== null && value === 0n && decided.get(to) === data ? null : "this process has not checked the epoch itself";
}

/** Stores the verdict and the transaction that carries it out in one step, and sends it. */
async function conclude(context: Attester, subject: Subject, result: NewReview & { verdict: Verdict }, signal: AbortSignal): Promise<void> {
  const { db, outbox, decided } = context;
  const intent = carryingOut(subject, result.verdict);
  decided.set(intent.to, intent.data);
  await db.transaction(async (tx) => {
    await saveReview(tx, context, subject, result);
    await createOutboxStore(tx).enqueue(outbox.sender, intent);
  });
  await outbox.pump(signal);
}

/**
 * Gets ready for the second look at an epoch that was in doubt, for which everything is read anew.
 * Returns false when it is too early for that, or when transfers have to be read first.
 */
async function startOver(context: Attester, subject: Subject, known: ReviewRow): Promise<boolean> {
  const { db, store, finder, doubted, log } = context;
  const { state, epoch } = subject;
  const pause = state.staleAfter / 4n < LONGEST_PAUSE_SECONDS ? state.staleAfter / 4n : LONGEST_PAUSE_SECONDS;
  if (known.checkedAt.getTime() + Number(pause) * 1_000 > Date.now()) return false;
  const policy = await readPolicy(db, epoch.policyHash);
  const isHistoryInDoubt = policy?.mode === "holders-twab" && known.checks.some(({ id, passed }) => !passed && ABOUT_TRANSFERS.includes(id));
  finder.forget();
  // Other distributors wait while a token is read again, so only do that for a reason.
  if (isHistoryInDoubt) {
    doubted.add(policy.token);
    await store.forget(policy.token);
  }
  await saveReview(db, context, subject, { attempt: 2, verdict: "rechecking", checks: known.checks });
  log.info({ distributor: state.address, epochId: epoch.id.toString() }, "checking an epoch again, from data that is read anew");
  return !isHistoryInDoubt;
}

/** Reaches a verdict about a proposal, or waits. */
async function decide(context: Attester, subject: Subject, signal: AbortSignal): Promise<void> {
  const { db, log, alert, outbox, decided } = context;
  const { state, epoch, safe } = subject;
  const about = { distributor: state.address, epochId: epoch.id.toString() };
  const stored = await readReview(context, subject);
  if (stored !== null && stored.verdict !== "rechecking") {
    const intent = carryingOut(subject, stored.verdict);
    const status = (await outbox.find(intent.purpose))?.status;
    // Decided before. If the transaction failed, it goes out again. An earlier process may have decided
    // that, and then only what it has signed already goes out without another look.
    if (status === "sent" || status === "confirmed" || decided.get(state.address) === intent.data) {
      await outbox.enqueue(intent);
      await outbox.pump(signal);
      return;
    }
  }
  const known = stored?.verdict === "rechecking" ? stored : null;
  if (known?.attempt === 1 && !(await startOver(context, subject, known))) return;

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
  // First the alarm, because sending the transaction can fail. Anybody can send funds right before a
  // proposal, as often as they like. Without the epoch in its text, that alarm comes every six hours at most.
  const isAboutFunds = failed.every(({ id }) => id === "A8");
  alert("ATTESTER_REJECTED", isAboutFunds
    ? `proposals for ${state.address} pay out something other than its funds (A8)`
    : `epoch ${epoch.id} of ${state.address} failed ${failed.map(({ id }) => id).join(", ")}`, { ...about, failed });
  await conclude(context, subject, { attempt, verdict: "cancelled", checks: result.checks }, signal);
}

/** Whether the operators of a distributor have changed since the epoch was confirmed, so that another attester may have done that. */
async function hasChangedHands({ client, finder }: Attester, { state, epoch }: Subject, confirmedAt: bigint, signal: AbortSignal): Promise<boolean> {
  const fromBlock = await finder.firstAtOrAfter(confirmedAt);
  const query = { address: state.address, topics: [[ATTESTED, ROLES_APPLIED] as Hex[]], fromBlock, toBlock: await client.getBlockNumber(), signal };
  let changes = 0;
  await readLogs(client, query, (logs) => {
    for (const { topics: [name, id] } of logs) {
      if (name === ROLES_APPLIED) changes += 1;
      else if (BigInt(id ?? 0) === epoch.id) changes = 0; // both can happen in the same second
    }
    return Promise.resolve(changes === 0);
  });
  return changes > 0;
}

/**
 * Looks at an epoch that was confirmed without a record here. After a loss of data the checks pass,
 * and the record is written again. Otherwise somebody else has our key. A fault of the RPC looks the
 * same, so what is only in doubt gets a second look here, too. But what nobody could check in time is
 * cancelled as well, because a thief can also just keep the ledger to himself.
 */
async function vouch(context: Attester, subject: Subject, signal: AbortSignal): Promise<void> {
  const { db, strange, alert, log } = context;
  const { state, epoch, safe, now } = subject;
  const { claimableAt } = epoch;
  const confirmedAt = claimableAt - state.reviewPeriod;
  if (confirmedAt < state.oursSince) return; // the attester before this one confirmed it
  const name = `${state.address}:${epoch.id}`;
  const { since, next } = strange.get(name) ?? { since: Date.now(), next: 0 };
  const isOutOfTime = () =>
    epoch.status === "Review" ? now() >= lastCall({ claimableAt, reviewPeriod: state.reviewPeriod }) : epoch.status === "Open" && Date.now() - since > DAY_MS;
  if (next === Infinity || (next > Date.now() && !isOutOfTime())) return;
  const known = await readReview(context, subject);
  if (known?.verdict === "attested") return;
  strange.set(name, { since, next: Date.now() + MINUTE_MS });

  const attempt = known === null ? 1 : 2;
  let result: Review;
  try {
    const isSecond = known?.attempt === 1 && known.verdict === "rechecking";
    if (isSecond && !(await startOver(context, subject, known))) throw new NotYet("it is too early for the second look");
    result = await review(context, state, epoch, { withMoney: false, safe, signal });
  } catch (error) {
    if (signal.aborted || !isOutOfTime()) throw error;
    result = { verdict: "wrong input", checks: [{ id: "A2", passed: false, detail: `There was no time left to check this epoch: ${reasonOf(error)}` }] };
  }
  if (result.verdict === "passed") {
    await saveReview(db, context, subject, { attempt, verdict: "attested", checks: result.checks });
    return;
  }
  if (result.verdict === "in doubt" && attempt === 1 && !isOutOfTime()) {
    await saveReview(db, context, subject, { attempt, verdict: "rechecking", checks: result.checks });
    return;
  }
  // It may have seen no other attester here only because its records are new.
  if (state.oursSince === 0n && !isOutOfTime() && now() - confirmedAt < WEEK && (await hasChangedHands(context, subject, confirmedAt, signal))) {
    strange.set(name, { since, next: Infinity });
    log.info({ distributor: state.address, epochId: epoch.id.toString() }, "an epoch from the time of another attester does not follow our rules");
    return;
  }
  strange.set(name, { since, next: Infinity });
  const failed = result.checks.filter(({ passed }) => !passed);
  alert("UNEXPECTED_ATTESTATION", `epoch ${epoch.id} of ${state.address} was confirmed with our key, but not by us`, {
    distributor: state.address, epochId: epoch.id.toString(), failed,
  });
  if (epoch.status !== "Review") return; // too late to cancel, or somebody was faster
  await conclude(context, subject, { attempt, verdict: "cancelled", checks: result.checks }, signal);
}
