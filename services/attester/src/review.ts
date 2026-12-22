// Checks a proposal in every way that docs/06 section 6 lists. Everything is read through
// the attester's own RPC, except for the ledger and the policy, which have to match the
// hashes on chain.
import { promisify } from "node:util";
import { gunzip as gunzipCallback } from "node:zlib";
import { HistoryGone } from "@azara/chain/balances";
import type { TransferStore } from "@azara/chain/balances";
import type { BlockFinder, BlockTime } from "@azara/chain/blocks";
import { isFullPool, maxPoolOf } from "@azara/chain/config";
import type { ChainConfig } from "@azara/chain/config";
import type { DistributorState, EpochOnChain } from "@azara/chain/distributor";
import { readLogs, transferTopics } from "@azara/chain/logs";
import type { Log, LogQuery } from "@azara/chain/logs";
import { reconcileLedger } from "@azara/chain/reconcile";
import { buildLedgerInput, findWindow, fitsLedger, partOf } from "@azara/chain/snapshot";
import type { Db } from "@azara/db";
import { ledgers, policies } from "@azara/db/schema";
import type { ReviewCheck } from "@azara/db/schema";
import { AzaraError, hashLedger, hashPolicy, parsePolicy, readLedgerHeader, writeLedger, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, LedgerHeader, LedgerInput, Policy } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { eq } from "drizzle-orm";
import { decodeEventLog, encodeEventTopics, numberToHex } from "viem";
import type { PublicClient } from "viem";
import type { Engine } from "./engine.ts";

const gunzip = promisify(gunzipCallback);

const LARGEST_LEDGER = 160 * 1024 * 1024;
/** More blocks than the chain makes in one second. */
const BLOCKS_PER_SECOND = 100n;
/** Money that arrived this long before a proposal may be missing from its pool. */
const RECENT_SECONDS = 600n;
/** How long a proposal may take from the moment its period was chosen. */
const LONGEST_DELAY = 6n * 3_600n;

export type Reviewer = {
  db: Db;
  client: PublicClient;
  finder: BlockFinder;
  store: TransferStore;
  config: ChainConfig;
  engine: Engine;
};

export type Review = {
  /**
   * "wrong input" is final. "in doubt" means that something differs from what this service
   * sees, which could also be the fault of its RPC.
   */
  verdict: "passed" | "wrong input" | "in doubt";
  checks: ReviewCheck[];
};

/** There can be no verdict at the moment, because something is still missing. */
export class NotYet extends Error {}

type Proposal = { block: bigint; pool: bigint; startBlock: bigint; endBlock: bigint; recipients: bigint };

const topicOf = (eventName: "EpochProposed" | "EpochContext" | "EpochAttested" | "EpochClosed" | "Funded") =>
  (encodeEventTopics({ abi: distributorAbi, eventName }) as Hex[])[0] ?? "0x";
const idTopic = (epochId: bigint) => numberToHex(epochId, { size: 32 });

async function collectLogs(client: PublicClient, query: LogQuery): Promise<Log[]> {
  const found: Log[] = [];
  await readLogs(client, query, (logs) => {
    found.push(...logs);
    return Promise.resolve();
  });
  return found;
}

/** The parts of a proposal that the contract only writes into its events. */
async function readProposal({ client, finder }: Reviewer, distributor: Address, epoch: EpochOnChain): Promise<Proposal> {
  const [first, latest] = [await finder.firstAtOrAfter(epoch.proposedAt), await client.getBlockNumber()];
  const logs = await collectLogs(client, {
    address: distributor,
    topics: [[topicOf("EpochProposed"), topicOf("EpochContext")], idTopic(epoch.id)],
    fromBlock: first,
    toBlock: first + BLOCKS_PER_SECOND < latest ? first + BLOCKS_PER_SECOND : latest,
  });
  const events = logs.map(({ topics, data, blockNumber }) => ({
    blockNumber, ...decodeEventLog({ abi: distributorAbi, topics: topics as [Hex, ...Hex[]], data }),
  }));
  const proposed = events.find((event) => event.eventName === "EpochProposed");
  const context = events.find((event) => event.eventName === "EpochContext");
  if (proposed === undefined || context === undefined) throw new NotYet(`the RPC does not have the events of epoch ${epoch.id} yet`);
  const { startBlock, endBlock, recipients } = context.args;
  return { block: proposed.blockNumber, pool: proposed.args.pool, startBlock, endBlock, recipients: BigInt(recipients) };
}

async function readLedger(db: Db, dataHash: Hex): Promise<Uint8Array | null> {
  const [row] = await db.select({ body: ledgers.bodyGzip }).from(ledgers).where(eq(ledgers.dataHash, dataHash));
  if (row === undefined) throw new NotYet(`the ledger ${dataHash} is not stored`);
  return await gunzip(row.body, { maxOutputLength: LARGEST_LEDGER }).then((bytes) => new Uint8Array(bytes), () => null);
}

/** Reads a policy and proves that it is the one behind `hash`. Null when it is another one. */
export async function readPolicy(db: Db, hash: Hex): Promise<Policy | null> {
  const [row] = await db.select({ body: policies.body }).from(policies).where(eq(policies.hash, hash));
  if (row === undefined) throw new NotYet(`the policy ${hash} is not stored`);
  try {
    const policy = parsePolicy(row.body);
    return hashPolicy(policy) === hash ? policy : null;
  } catch {
    return null;
  }
}

type Field = [name: string, found: unknown, expected: unknown];

/** Says which field differs first. Null when none does. */
function difference(fields: readonly Field[]): string | null {
  const wrong = fields.find(([, found, expected]) => found !== expected);
  return wrong === undefined ? null : `The ${wrong[0]} is ${String(wrong[1])}, and should be ${String(wrong[2])}.`;
}

export type ReviewOptions = {
  /** Money is only looked at while the proposal is fresh: later, nobody can say what was there before it. */
  withMoney: boolean;
  safe: BlockTime;
  /** Stops it between two requests, because an old proposal can take thousands of them. */
  signal: AbortSignal;
};

/** Throws when it can't tell, for example because an RPC doesn't answer. */
export async function review(
  reviewer: Reviewer, state: DistributorState, epoch: EpochOnChain, { withMoney, safe, signal }: ReviewOptions,
): Promise<Review> {
  const { db, client, finder, store, config, engine } = reviewer;
  const checks: ReviewCheck[] = [];
  /** Notes what is wrong, or `fine` when `problem` is null. */
  const check = (id: string, problem: string | null, fine: string) => {
    checks.push({ id, passed: problem === null, detail: problem ?? fine });
  };
  const conclude = (failed: Review["verdict"]): Review => ({ verdict: checks.every(({ passed }) => passed) ? "passed" : failed, checks });

  check("A1", null, `The factory ${config.factory} created this distributor, and it names this attester.`);
  const bytes = await readLedger(db, epoch.dataHash);
  const isRight = bytes !== null && hashLedger(bytes) === epoch.dataHash;
  check("A2", isRight ? null : "The stored ledger has another hash than the contract.", "The ledger has the hash that the contract stores.");
  if (!isRight) return conclude("wrong input");

  const policy = await readPolicy(db, epoch.policyHash);
  if (policy === null) {
    check("A4", "The stored policy has another hash than the contract.", "");
    return conclude("wrong input");
  }
  let header: LedgerHeader;
  try {
    header = readLedgerHeader(bytes);
  } catch (error) {
    check("A3", `The header of the ledger can't be read: ${String(error)}`, "");
    return conclude("wrong input");
  }
  const unlikeState = difference([
    ["chain", header.chainId, BigInt(config.chainId)],
    ["distributor", header.distributor, state.address],
    ["epoch", header.epochId, epoch.id],
    ["policy", header.policyHash, epoch.policyHash],
    ["start of the period", header.periodStart, epoch.periodStart],
    ["end of the period", header.periodEnd, epoch.periodEnd],
  ]);
  const unlikePolicy = difference([
    ["mode", header.mode, policy.mode],
    ["token", "token" in header ? header.token : null, policy.mode === "holders-twab" ? policy.token : null],
    ["minimum payout", header.minAmount, BigInt(policy.minAmount)],
    ["asset of the policy", policy.asset, state.asset],
    ["chain of the policy", policy.chainId, String(config.chainId)],
  ]);
  // Everything after this costs requests, which others need while this one has to wait anyway.
  const isLikely = unlikeState === null && unlikePolicy === null && header.endBlock <= safe.number;
  if (isLikely && policy.mode === "holders-twab") {
    const next = await store.nextBlock(policy.token);
    if (next === null || next < header.endBlock) {
      throw new NotYet(`the transfers of ${policy.token} are read up to block ${next ?? 0n}, and the period ends at block ${header.endBlock}`);
    }
  }

  const proposal = await readProposal(reviewer, state.address, epoch);
  const { pool, startBlock, endBlock } = proposal;
  const unlikeEvents = difference([
    ["first block", header.startBlock, startBlock],
    ["block after the last", header.endBlock, endBlock],
    ["pool", header.pool, pool],
  ]);
  check("A3", unlikeState ?? unlikeEvents, "The header of the ledger says the same as the contract.");
  const tooSmall = pool < BigInt(policy.minPool) ? `The pool is ${pool}, and the policy wants at least ${policy.minPool}.` : null;
  check("A4", unlikePolicy ?? tooSmall, "The ledger follows the policy that the contract applied to this period.");
  if (checks.some(({ passed }) => !passed)) return conclude("wrong input");

  // From here on a difference may be our own fault, so every check gets its turn.
  const window = await findWindow(finder, { start: epoch.periodStart, end: epoch.periodEnd }, safe);
  const step = BigInt(policy.periodSeconds);
  const covered = (epoch.periodEnd - epoch.periodStart) / step;
  // How many periods were over when it was proposed, and how many at least when it was computed.
  const over = (epoch.proposedAt - epoch.periodStart) / step;
  const overBefore = (epoch.proposedAt - LONGEST_DELAY - epoch.periodStart) / step;
  const lookIfCut = async (): Promise<boolean> => {
    if (policy.mode === "fixed-split" || covered >= over) return false;
    const longer = await findWindow(finder, { start: epoch.periodStart, end: epoch.periodEnd + step }, safe);
    return !(await fitsLedger({ store, maxTransfers: config.maxTransfers }, policy.token, longer));
  };
  let cut: Promise<boolean> | undefined;
  /** Whether it could not cover more, because one more period would not fit into its ledger. */
  const isCut = () => (cut ??= lookIfCut());
  const wrongWindow = difference([
    ["first block", startBlock, window.startBlock],
    ["block after the last", endBlock, window.endBlock],
    ["remainder of the period's length", (epoch.periodEnd - epoch.periodStart) % step, 0n],
    // An epoch covers every period that is over. Leaving some out would favor certain holders.
    ["number of periods left out", covered < overBefore && !(await isCut()) ? overBefore - covered : 0n, 0n],
  ]);
  check("A5", wrongWindow, "The blocks of the period are the same through this service's own RPC, and final.");

  const own: LedgerInput | { problem: string } = await buildLedgerInput({
    store, chainId: BigInt(config.chainId), distributor: state.address, epochId: epoch.id, policy, policyHash: epoch.policyHash,
    periodStart: epoch.periodStart, periodEnd: epoch.periodEnd, window: { startBlock, endBlock }, pool, maxTransfers: config.maxTransfers,
  }).catch(asProblem);
  check("A6", "problem" in own ? own.problem : firstDifference(bytes, writeLedger(own)), "The rows are the same as those from this service's own RPC.");

  if (withMoney) {
    const limit = maxPoolOf(config, state.asset);
    const minPool = BigInt(policy.minPool);
    // Only payouts ever leave a distributor, so before the proposal there can't have been more than this.
    const held = state.available + epoch.total < limit ? state.available + epoch.total : limit;
    const most = partOf(held, { covered, over: overBefore }, minPool);
    check("A7", pool <= most ? null : `The pool is ${pool}, and may be at most ${most}.`, "The pool is within the limit and what the distributor holds.");
    /** What the pool should have been if this much was there. Null when it is enough. */
    const missedPool = async (free: bigint): Promise<bigint | null> => {
      if (isFullPool(pool, free, limit)) return null;
      const least = (await isCut()) ? partOf(free, { covered, over }, minPool) : free;
      return isFullPool(pool, least, limit) ? null : least;
    };
    // To find out what has arrived since takes many requests. Most of the time it makes no difference.
    let missed = await missedPool(held);
    if (missed !== null) missed = await missedPool(await leastPool(reviewer, state, epoch, proposal, limit, signal));
    check("A8", missed === null ? null : `The pool is ${pool}, and should be at least ${missed}.`, "The pool pays out what was there.");
  }

  const answer = await engine.run(bytes);
  const wrongResult = answer.ok
    ? difference([
        ["root", epoch.root, answer.root],
        ["total", epoch.total, answer.total],
        ["number of recipients", proposal.recipients, answer.count],
      ])
    : `The second engine stops with ${answer.code}.`;
  check("A9", wrongResult, "The second engine computes the same root, total and number of recipients.");

  if (policy.mode === "fixed-split") {
    check("A10", null, "The shares come from the policy, so there are no balances to compare.");
  } else if ("problem" in own || own.mode !== "holders-twab") {
    check("A10", "The balances can't be compared, because the rows could not be built.", "");
  } else {
    const compared = await reconcileLedger({ client, store, signal }, own, epoch.dataHash).catch(asProblem);
    const problem = "problem" in compared ? compared.problem : compared.ok ? null : compared.differences.slice(0, 3).join("; ");
    check("A10", problem, "The total supply and the compared balances match what the token itself says.");
  }
  return conclude("in doubt");
}

/** Transfers that don't add up are an answer. Every other error means that there is none. */
function asProblem(error: unknown): { problem: string } {
  if (error instanceof HistoryGone) throw new NotYet(error.message); // says nothing about the proposal
  if (error instanceof AzaraError && (error.code === "RECONCILIATION_FAILED" || error.code === "CAPACITY_EXCEEDED")) {
    return { problem: error.message };
  }
  throw error;
}

/** Shows the first line that differs. Null when both ledgers are the same, byte for byte. */
function firstDifference(theirs: Uint8Array, ours: Uint8Array): string | null {
  if (hashLedger(theirs) === hashLedger(ours)) return null;
  const lines = (bytes: Uint8Array) => new TextDecoder().decode(bytes).split("\n");
  const [a, b] = [lines(theirs), lines(ours)];
  const at = [...a, ""].findIndex((line, i) => line !== b[i]);
  return `Line ${at + 1} of the ledger is "${a[at] ?? ""}", and should be "${b[at] ?? ""}".`;
}

/**
 * What had to be paid out at least: everything that was free just before the proposal, up
 * to the limit. Money that arrived in the last minutes does not count, because the
 * publisher may have looked before that. Otherwise anybody could have an epoch rejected
 * by sending a little, or by closing an old epoch, at the right moment.
 */
async function leastPool(
  { client, finder }: Reviewer, { address, asset }: DistributorState, epoch: EpochOnChain, proposal: Proposal, limit: bigint, signal: AbortSignal,
): Promise<bigint> {
  const read = { abi: distributorAbi, address, functionName: "available" } as const;
  const atMost = (free: bigint) => (free < limit ? free : limit);
  let free = await client.readContract({ ...read, blockNumber: proposal.block - 1n }).catch(() => null);
  if (free === null) {
    // The RPC has forgotten that state. Undo what has happened since instead.
    const latest = await client.getBlockNumber();
    const now = await client.readContract({ ...read, blockNumber: latest });
    free = now + epoch.total - (await arrivedIn(client, { address, asset, fromBlock: proposal.block, toBlock: latest, signal }));
  }
  if (isFullPool(proposal.pool, free, limit)) return atMost(free);
  const first = await finder.firstAtOrAfter(epoch.proposedAt - RECENT_SECONDS);
  const recent = await arrivedIn(client, { address, asset, fromBlock: first, toBlock: proposal.block - 1n, signal });
  return free > recent ? atMost(free - recent) : 0n;
}

type LogRange = { address: Address; asset: Address; fromBlock: bigint; toBlock: bigint; signal: AbortSignal };

/** What was sent to a distributor, and what closed epochs gave back to it. */
async function arrivedIn(client: PublicClient, { address, asset, ...range }: LogRange): Promise<bigint> {
  const isEther = asset === ZERO_ADDRESS;
  const logs = await collectLogs(client, { address, topics: [[topicOf("EpochClosed"), ...(isEther ? [topicOf("Funded")] : [])]], ...range });
  if (!isEther) logs.push(...(await collectLogs(client, { address: asset, topics: transferTopics([address]), ...range })));
  // Each of these events carries the amount alone, so it can be read without decoding the rest.
  return logs.reduce((sum, { data }) => sum + BigInt(data), 0n);
}

/** Who confirmed an epoch. Null when the RPC no longer finds the event. */
export async function attestedBy({ client, finder }: Reviewer, distributor: Address, epochId: bigint): Promise<Address | null> {
  const read = { abi: distributorAbi, address: distributor } as const;
  const [{ claimableAt }, reviewPeriod] = await Promise.all([
    client.readContract({ ...read, functionName: "epoch", args: [epochId] }),
    client.readContract({ ...read, functionName: "reviewPeriod" }),
  ]);
  const first = await finder.firstAtOrAfter(claimableAt - reviewPeriod);
  const latest = await client.getBlockNumber();
  const [found] = await collectLogs(client, {
    address: distributor,
    topics: [topicOf("EpochAttested"), idTopic(epochId)],
    fromBlock: first,
    toBlock: first + BLOCKS_PER_SECOND < latest ? first + BLOCKS_PER_SECOND : latest,
  });
  if (found === undefined) return null;
  const { from } = await client.getTransaction({ hash: found.transactionHash });
  return from.toLowerCase() as Address;
}
