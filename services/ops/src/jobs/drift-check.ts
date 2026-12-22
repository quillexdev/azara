// Compares what the database says about every distributor with the contracts themselves. The
// indexer builds the database from events, so a difference means that one was lost or misread.
import { chunk } from "@azara/db";
import { chainHead, distributors, epochs } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { pause } from "@azara/shared";
import { lte, sql } from "drizzle-orm";
import type { Ops } from "../autopilot/context.ts";
import type { Job } from "./runs.ts";

const LOOKS = 4;
const LOOK_AGAIN_MS = 5_000;
/** An indexer that stands still would make every comparison with an old block look fine. */
const OLDEST_HEAD_SECONDS = 900;
const ASKED_AT_ONCE = 500;
const SHOWN = 50;

/** One value from the database, and how to ask the contract for the same. */
type Value = { distributor: Address; field: string; value: bigint; ask: () => Promise<bigint> };
export type Difference = { distributor: Address; field: string; database: string; chain: string };

type Snapshot = { block: bigint; age: number; distributors: number; epochs: number; values: Value[] };
type Source = Pick<Ops, "db" | "client">;

/** Reads everything at one moment, and asks about the newest block that the indexer knows. Null before the first one. */
async function takeSnapshot({ db, client }: Source): Promise<Snapshot | null> {
  return await db.transaction(async (tx) => {
    const [head] = await tx
      .select({ block: chainHead.latestBlock, age: sql<number>`extract(epoch from now() - ${chainHead.updatedAt})::float8` })
      .from(chainHead);
    if (head === undefined) return null;
    const created = await tx
      .select({ address: distributors.address, epochCount: distributors.epochCount })
      .from(distributors)
      .where(lte(distributors.createdBlock, head.block));
    const known = await tx
      .select({ distributor: epochs.distributor, id: epochs.id, status: epochs.status, total: epochs.total, claimed: epochs.claimed })
      .from(epochs);

    const at = (address: Address) => ({ abi: distributorAbi, address, blockNumber: head.block }) as const;
    const reserved = new Map<Address, bigint>();
    for (const { distributor, status, total, claimed } of known) {
      if (status === "proposed" || status === "review") reserved.set(distributor, (reserved.get(distributor) ?? 0n) + total - claimed);
    }
    const values: Value[] = created.flatMap(({ address, epochCount }) => [
      {
        distributor: address, field: "epochCount", value: BigInt(epochCount),
        ask: () => client.readContract({ ...at(address), functionName: "epochCount" }),
      },
      {
        distributor: address, field: "reserved", value: reserved.get(address) ?? 0n,
        ask: () => client.readContract({ ...at(address), functionName: "reserved" }),
      },
    ]);
    for (const { distributor, id, claimed } of known) {
      values.push({
        distributor, field: `claimed in epoch ${id}`, value: claimed,
        ask: async () => (await client.readContract({ ...at(distributor), functionName: "epoch", args: [BigInt(id)] })).claimed,
      });
    }
    return { block: head.block, age: head.age, distributors: created.length, epochs: known.length, values };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

async function compare(values: readonly Value[], signal: AbortSignal): Promise<Difference[]> {
  const differences: Difference[] = [];
  for (const part of chunk(values, ASKED_AT_ONCE)) {
    signal.throwIfAborted();
    const answers = await Promise.all(part.map(({ ask }) => ask()));
    part.forEach(({ distributor, field, value }, i) => {
      if (answers[i] !== value) differences.push({ distributor, field, database: String(value), chain: String(answers[i]) });
    });
  }
  return differences;
}

/**
 * The indexer stores events a moment before the block that they belong to, so the first look can
 * show a difference that is none. A real one is still there at every later look.
 */
async function findDifferences(source: Source, signal: AbortSignal): Promise<(Omit<Snapshot, "values"> & { differences: Difference[] }) | null> {
  let differences: Difference[] | null = null;
  for (let look = 1; ; look++) {
    const snapshot = await takeSnapshot(source);
    if (snapshot === null) return null;
    const { values, ...rest } = snapshot;
    if (rest.age > OLDEST_HEAD_SECONDS) throw new Error(`the indexer has not moved for ${Math.round(rest.age / 60)} minutes`);
    const found = await compare(values, signal);
    const isKnown = ({ distributor, field }: Difference) =>
      differences === null || differences.some((one) => one.distributor === distributor && one.field === field);
    differences = found.filter(isKnown);
    if (differences.length === 0 || look === LOOKS) return { ...rest, differences };
    await pause(LOOK_AGAIN_MS, signal);
  }
}

export function createDriftCheck(ops: Source & Pick<Ops, "alert">): Job {
  return {
    name: "drift-check", limitMs: 10 * 60_000,
    run: async (signal) => {
      const result = await findDifferences(ops, signal);
      if (result === null) return null;
      const { block, distributors: compared, epochs: known, differences } = result;
      const [first] = differences;
      if (first !== undefined) {
        const { field, distributor, database, chain } = first;
        ops.alert("DRIFT", `${field} of ${distributor} is ${database} in the database and ${chain} on chain`, { differences: differences.length });
      }
      const summary = { block, distributors: compared, epochs: known, differences: differences.slice(0, SHOWN) };
      return { passed: differences.length === 0, summary };
    },
  };
}
