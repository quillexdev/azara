import type { Address, Transfer } from "@azara/protocol";
import type { Balances, Checkpoint, TransferStore } from "@azara/chain/balances";
import { and, asc, count, desc, eq, gte, lt, lte, sql } from "drizzle-orm";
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
  const checkpointBlock = async (token: Address, block: bigint) => {
    const [newest] = await db
      .select({ block: balanceCheckpoints.blockNumber })
      .from(balanceCheckpoints)
      .where(and(eq(balanceCheckpoints.token, token), lte(balanceCheckpoints.blockNumber, block)))
      .orderBy(desc(balanceCheckpoints.blockNumber))
      .limit(1);
    return newest?.block ?? null;
  };

  return {
    nextBlock: (token) => nextBlock(token),

    async start(token, block) {
      await db
        .insert(chainCursors)
        .values({ stream: tokenStream(token), startBlock: block, nextBlock: block })
        .onConflictDoNothing();
    },

    async append(token, transfers, next) {
      await db.transaction(async (tx) => {
        const rows = transfers.map(({ block, logIndex, from, to, amount }) => ({
          token, blockNumber: block, logIndex, fromAddress: from, toAddress: to, amount,
        }));
        for (const part of chunk(rows)) await tx.insert(tokenTransfers).values(part).onConflictDoNothing();
        const { rowCount } = await tx
          .update(chainCursors)
          .set({ nextBlock: next, updatedAt: sql`now()` })
          .where(eq(chainCursors.stream, tokenStream(token)));
        // Another process may have forgotten the token to have it read again from the start.
        if (rowCount !== 1) throw new Error(`${token} was forgotten while its transfers were read`);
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

    async count(token, from, to) {
      const [row] = await db
        .select({ count: count() })
        .from(tokenTransfers)
        .where(
          and(
            token === undefined ? undefined : eq(tokenTransfers.token, token),
            from === undefined ? undefined : gte(tokenTransfers.blockNumber, from),
            to === undefined ? undefined : lt(tokenTransfers.blockNumber, to),
          ),
        );
      return row?.count ?? 0;
    },

    async largest() {
      const [row] = await db
        .select({ token: tokenTransfers.token })
        .from(tokenTransfers)
        .groupBy(tokenTransfers.token)
        .orderBy(desc(count()), asc(tokenTransfers.token))
        .limit(1);
      return row?.token ?? null;
    },

    checkpointBlock,

    async checkpoint(token, block): Promise<Checkpoint | null> {
      const newest = await checkpointBlock(token, block);
      if (newest === null) return null;
      const rows = await db
        .select({ account: balanceCheckpoints.account, balance: balanceCheckpoints.balance })
        .from(balanceCheckpoints)
        .where(and(eq(balanceCheckpoints.token, token), eq(balanceCheckpoints.blockNumber, newest)));
      const balances: Balances = new Map(rows.map(({ account, balance }) => [account, balance]));
      return { block: newest, balances };
    },

    async saveCheckpoint(token, { block, balances }) {
      const rows = [...balances].map(([account, balance]) => ({ token, blockNumber: block, account, balance }));
      await db.transaction(async (tx) => {
        for (const part of chunk(rows)) await tx.insert(balanceCheckpoints).values(part).onConflictDoNothing();
      });
    },

    /** Keeps the newest two checkpoints and everything from the older one on. */
    async prune(token, needed) {
      await db.transaction(async (tx) => {
        const checkpoints = await tx
          .selectDistinct({ block: balanceCheckpoints.blockNumber })
          .from(balanceCheckpoints)
          .where(eq(balanceCheckpoints.token, token))
          .orderBy(desc(balanceCheckpoints.blockNumber));
        const keepFrom = checkpoints.slice(1).find(({ block }) => block <= needed)?.block;
        if (keepFrom === undefined) return;
        const isOld = (table: typeof tokenTransfers | typeof balanceCheckpoints) =>
          and(eq(table.token, token), lt(table.blockNumber, keepFrom));
        await tx.delete(tokenTransfers).where(isOld(tokenTransfers));
        await tx.delete(balanceCheckpoints).where(isOld(balanceCheckpoints));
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

