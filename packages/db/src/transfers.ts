import type { Address, Transfer } from "@azara/protocol";
import type { Balances, Checkpoint, TransferStore } from "@azara/chain/balances";
import { and, asc, desc, eq, lt, lte, sql } from "drizzle-orm";
import type { Db, Tx } from "./client.ts";
import { balanceCheckpoints, chainCursors, tokenTransfers } from "./schema.ts";

/** Postgres accepts 65,535 parameters in one statement. */
const ROWS_PER_INSERT = 5_000;
const ROWS_PER_READ = 20_000;

export function chunk<T>(rows: readonly T[], size = ROWS_PER_INSERT): T[][] {
  const chunks: T[][] = [];
  for (let at = 0; at < rows.length; at += size) chunks.push(rows.slice(at, at + size));
  return chunks;
}

export const tokenStream = (token: Address) => `token:${token}`;

/** Keeps transfers in the schema that `db` looks in first. */
export function createTransferStore(db: Db): TransferStore {
  const nextBlock = async (token: Address, at: Db | Tx = db) => {
    const [row] = await at.select().from(chainCursors).where(eq(chainCursors.stream, tokenStream(token)));
    return row?.nextBlock ?? null;
  };

  return {
    nextBlock: (token) => nextBlock(token),

    async start(token, block) {
      await db.insert(chainCursors).values({ stream: tokenStream(token), nextBlock: block }).onConflictDoNothing();
    },

    async append(token, transfers, next) {
      await db.transaction(async (tx) => {
        const rows = transfers.map(({ block, logIndex, from, to, amount }) => ({
          token, blockNumber: block, logIndex, fromAddress: from, toAddress: to, amount,
        }));
        for (const part of chunk(rows)) await tx.insert(tokenTransfers).values(part).onConflictDoNothing();
        await tx
          .update(chainCursors)
          .set({ nextBlock: next, updatedAt: sql`now()` })
          .where(eq(chainCursors.stream, tokenStream(token)));
      });
    },

    async *transfers(token, from, to) {
      let after = { block: from, logIndex: -1 };
      for (;;) {
        const rows: Transfer[] = await db
          .select({
            block: tokenTransfers.blockNumber,
            logIndex: tokenTransfers.logIndex,
            from: tokenTransfers.fromAddress,
            to: tokenTransfers.toAddress,
            amount: tokenTransfers.amount,
          })
          .from(tokenTransfers)
          .where(
            and(
              eq(tokenTransfers.token, token),
              sql`(${tokenTransfers.blockNumber}, ${tokenTransfers.logIndex}) > (${after.block}::bigint, ${after.logIndex}::integer)`,
              lt(tokenTransfers.blockNumber, to),
            ),
          )
          .orderBy(asc(tokenTransfers.blockNumber), asc(tokenTransfers.logIndex))
          .limit(ROWS_PER_READ);
        if (rows.length > 0) yield rows;
        const last = rows.at(-1);
        if (last === undefined || rows.length < ROWS_PER_READ) return;
        after = last;
      }
    },

    async checkpoint(token, block): Promise<Checkpoint | null> {
      const [newest] = await db
        .select({ block: balanceCheckpoints.blockNumber })
        .from(balanceCheckpoints)
        .where(and(eq(balanceCheckpoints.token, token), lte(balanceCheckpoints.blockNumber, block)))
        .orderBy(desc(balanceCheckpoints.blockNumber))
        .limit(1);
      if (newest === undefined) return null;
      const rows = await db
        .select({ account: balanceCheckpoints.account, balance: balanceCheckpoints.balance })
        .from(balanceCheckpoints)
        .where(and(eq(balanceCheckpoints.token, token), eq(balanceCheckpoints.blockNumber, newest.block)));
      const balances: Balances = new Map(rows.map(({ account, balance }) => [account, balance]));
      return { block: newest.block, balances };
    },

    async saveCheckpoint(token, { block, balances }) {
      const rows = [...balances].map(([account, balance]) => ({ token, blockNumber: block, account, balance }));
      await db.transaction(async (tx) => {
        for (const part of chunk(rows)) await tx.insert(balanceCheckpoints).values(part).onConflictDoNothing();
      });
    },

    async forget(token) {
      await db.transaction(async (tx) => {
        await tx.delete(tokenTransfers).where(eq(tokenTransfers.token, token));
        await tx.delete(balanceCheckpoints).where(eq(balanceCheckpoints.token, token));
        await tx.delete(chainCursors).where(eq(chainCursors.stream, tokenStream(token)));
      });
    },
  };
}

/**
 * Deletes what a checkpoint at or before `needed` already sums up, except the newest two
 * checkpoints. `needed` is the first block that an epoch may still ask about.
 */
export async function pruneTransfers(db: Db, token: Address, needed: bigint): Promise<void> {
  await db.transaction(async (tx) => {
    const blocks = await tx
      .selectDistinct({ block: balanceCheckpoints.blockNumber })
      .from(balanceCheckpoints)
      .where(eq(balanceCheckpoints.token, token))
      .orderBy(desc(balanceCheckpoints.blockNumber));
    const usable = blocks.map(({ block }) => block).filter((block) => block <= needed);
    const secondNewest = blocks[1]?.block;
    const keepFrom = usable.find((block) => secondNewest !== undefined && block <= secondNewest);
    if (keepFrom === undefined) return;
    await tx.delete(tokenTransfers).where(and(eq(tokenTransfers.token, token), lt(tokenTransfers.blockNumber, keepFrom)));
    await tx
      .delete(balanceCheckpoints)
      .where(and(eq(balanceCheckpoints.token, token), lt(balanceCheckpoints.blockNumber, keepFrom)));
  });
}

/** Whether everything from `block` on can still be answered from what is stored. */
export async function reachesBackTo(db: Db, token: Address, block: bigint): Promise<boolean> {
  const [oldest] = await db
    .select({ block: balanceCheckpoints.blockNumber })
    .from(balanceCheckpoints)
    .where(eq(balanceCheckpoints.token, token))
    .orderBy(asc(balanceCheckpoints.blockNumber))
    .limit(1);
  if (oldest === undefined || oldest.block <= block) return true;
  const [before] = await db
    .select({ block: tokenTransfers.blockNumber })
    .from(tokenTransfers)
    .where(and(eq(tokenTransfers.token, token), lt(tokenTransfers.blockNumber, oldest.block)))
    .limit(1);
  return before !== undefined;
}

