// Compares what the database says about every distributor with the contracts themselves. The
// indexer builds the database from events, so a difference means that one was lost or misread.
import { chunk } from "@azara/db";
import type { Db } from "@azara/db";
import { chainHead, distributors, epochs, opsRuns } from "@azara/db/schema";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { pause } from "@azara/shared";
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Ops } from "../autopilot/context.ts";
import type { Outcome } from "../command.ts";
import type { Job } from "./runs.ts";

const NAME = "drift-check";
/** Nobody can claim from an epoch any more once it has ended. For this long, every run still compares it. */
const RECENT_SECONDS = 2n * 86_400n;
/** Of those that ended before, each run compares so many. One day, all of them would take longer than a run may. */
const OLD_PER_RUN = 1_000;
const LOOKS = 4;
const LOOK_AGAIN_MS = 5_000;
/** An indexer that stands still would make every comparison with an old block look fine. */
const OLDEST_HEAD_SECONDS = 900;
const ASKED_AT_ONCE = 500;
const SHOWN = 50;

/** One value from the database, and how to ask the contract for the same. */
type Value = { distributor: Address; field: string; value: string; ask: () => Promise<bigint | string> };
export type Difference = { distributor: Address; field: string; database: string; chain: string };

/** Where an epoch stands in its table. */
type Place = { distributor: string; id: number };
/** Which epochs a run compares: all that had not ended by `endedAfter`, and of the others those after `after` and up to `upTo`. Null means no limit. */
type Choice = { endedAfter: bigint; after: Place | null; upTo: Place | null };
const EVERYTHING: Choice = { endedAfter: 0n, after: null, upTo: null };

/** What a run leaves for the next one. The rows of older versions don't have it. */
const bookmark = z.object({ goOnAfter: z.object({ distributor: z.string(), id: z.number() }).nullable() });

const place = sql`(${epochs.distributor}, ${epochs.id})`;
const rowOf = ({ distributor, id }: Place) => sql`(${distributor}, ${id}::integer)`;
/** Null while the epoch is only proposed. */
const end = sql`coalesce(${epochs.cancelledAt}, ${epochs.expiresAt})`;

/**
 * Lets the old epochs take turns. A run that has found a difference doesn't count, so the next one
 * asks about the same epochs again, until the difference is gone.
 */
async function choose(db: Db): Promise<Choice> {
  const [[head], [last]] = await Promise.all([
    db.select({ time: chainHead.latestTime }).from(chainHead),
    db.select({ summary: opsRuns.summary }).from(opsRuns).where(and(eq(opsRuns.command, NAME), eq(opsRuns.passed, true))).orderBy(desc(opsRuns.id)).limit(1),
  ]);
  if (head === undefined) return EVERYTHING; // there is nothing yet
  const endedAfter = head.time - RECENT_SECONDS;
  const after = bookmark.safeParse(last?.summary).data?.goOnAfter ?? null;
  const [upTo = null] = await db
    .select({ distributor: epochs.distributor, id: epochs.id })
    .from(epochs)
    .where(and(lte(end, endedAfter), after === null ? undefined : gt(place, rowOf(after))))
    .orderBy(asc(epochs.distributor), asc(epochs.id))
    .offset(OLD_PER_RUN - 1)
    .limit(1);
  return { endedAfter, after, upTo };
}

type Snapshot = { block: bigint; age: number; distributors: number; epochs: number; epochsCompared: number; values: Value[] };
type Source = Pick<Ops, "db" | "client">;

/** Reads everything at one moment, and asks about the newest block that the indexer knows. Null before the first one. */
async function takeSnapshot({ db, client }: Source, { endedAfter, after, upTo }: Choice): Promise<Snapshot | null> {
  return await db.transaction(async (tx) => {
    const [head] = await tx
      .select({ block: chainHead.latestBlock, age: sql<number>`extract(epoch from now() - ${chainHead.updatedAt})::float8` })
      .from(chainHead);
    if (head === undefined) return null;
    const created = await tx
      .select({
        address: distributors.address, epochCount: distributors.epochCount, nextPeriodStart: distributors.nextPeriodStart, owner: distributors.owner,
        pendingOwner: distributors.pendingOwner, publisher: distributors.publisher, attester: distributors.attester, policyHash: distributors.policyHash,
      })
      .from(distributors)
      .where(lte(distributors.createdBlock, head.block));
    const hasTurn = and(after === null ? sql`true` : gt(place, rowOf(after)), upTo === null ? sql`true` : lte(place, rowOf(upTo)));
    const chosen = await tx
      .select({ distributor: epochs.distributor, id: epochs.id, claimed: epochs.claimed })
      .from(epochs)
      .where(or(isNull(end), gt(end, endedAfter), hasTurn));
    // The contract counts every epoch that nobody has closed, however old it is.
    const held = await tx
      .select({ distributor: epochs.distributor, amount: sql`sum(${epochs.total} - ${epochs.claimed})`.mapWith(BigInt) })
      .from(epochs)
      .where(inArray(epochs.status, ["proposed", "review"]))
      .groupBy(epochs.distributor);

    const at = (address: Address) => ({ abi: distributorAbi, address, blockNumber: head.block }) as const;
    const reserved = new Map(held.map(({ distributor, amount }) => [distributor, amount]));
    const values: Value[] = created.flatMap(({ address, pendingOwner, ...row }) => {
      // The names are those of the contract.
      const stored = {
        epochCount: row.epochCount, reserved: reserved.get(address) ?? 0n, nextPeriodStart: row.nextPeriodStart, owner: row.owner,
        pendingOwner: pendingOwner ?? ZERO_ADDRESS, publisher: row.publisher, attester: row.attester, policyHash: row.policyHash,
      };
      return (Object.keys(stored) as (keyof typeof stored)[]).map((functionName) => ({
        distributor: address, field: functionName, value: String(stored[functionName]),
        ask: () => client.readContract({ ...at(address), functionName }),
      }));
    });
    for (const { distributor, id, claimed } of chosen) {
      values.push({
        distributor, field: `claimed in epoch ${id}`, value: String(claimed),
        ask: async () => (await client.readContract({ ...at(distributor), functionName: "epoch", args: [BigInt(id)] })).claimed,
      });
    }
    return { block: head.block, age: head.age, distributors: created.length, epochs: await tx.$count(epochs), epochsCompared: chosen.length, values };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

async function compare(values: readonly Value[], signal: AbortSignal): Promise<Difference[]> {
  const differences: Difference[] = [];
  for (const part of chunk(values, ASKED_AT_ONCE)) {
    signal.throwIfAborted();
    const answers = await Promise.all(part.map(({ ask }) => ask()));
    part.forEach(({ distributor, field, value }, i) => {
      const answer = String(answers[i]).toLowerCase(); // addresses come with a checksum
      if (answer !== value) differences.push({ distributor, field, database: value, chain: answer });
    });
  }
  return differences;
}

/**
 * The indexer stores events a moment before the block that they belong to, so the first look can
 * show a difference that is none. A real one is still there at every later look, so those only ask
 * about what has differed so far.
 */
async function findDifferences(source: Source, choice: Choice, signal: AbortSignal): Promise<(Omit<Snapshot, "values"> & { differences: Difference[] }) | null> {
  let differences: Difference[] | null = null;
  for (let look = 1; ; look++) {
    const snapshot = await takeSnapshot(source, choice);
    if (snapshot === null) return null;
    const { values, ...rest } = snapshot;
    if (rest.age > OLDEST_HEAD_SECONDS) throw new Error(`the indexer has not moved for ${Math.round(rest.age / 60)} minutes`);
    const hasDiffered = ({ distributor, field }: Value) =>
      differences === null || differences.some((one) => one.distributor === distributor && one.field === field);
    differences = await compare(values.filter(hasDiffered), signal);
    if (differences.length === 0 || look === LOOKS) return { ...rest, differences };
    await pause(LOOK_AGAIN_MS, signal);
  }
}

export function createDriftCheck(ops: Source & Pick<Ops, "alert">): Job {
  const check = async (choice: Choice, signal: AbortSignal): Promise<Outcome | null> => {
    const result = await findDifferences(ops, choice, signal);
    if (result === null) return null;
    const { block, distributors: compared, epochs: known, epochsCompared, differences } = result;
    const [first] = differences;
    if (first !== undefined) {
      const { field, distributor, database, chain } = first;
      const what = `${field} of ${distributor}`;
      ops.alert("DRIFT", `${what} is ${database} in the database and ${chain} on chain`, { differences: differences.length }, what);
    }
    const summary = { block, distributors: compared, epochs: known, epochsCompared, goOnAfter: choice.upTo, differences: differences.slice(0, SHOWN) };
    return { passed: differences.length === 0, summary };
  };
  return {
    name: NAME, limitMs: 10 * 60_000,
    run: async (signal) => await check(await choose(ops.db), signal),
    runAll: (signal) => check(EVERYTHING, signal),
  };
}
