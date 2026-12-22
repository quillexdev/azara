import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Transfer } from "@azara/protocol";
import type { TokenSize, TransferStore, TransferView } from "@azara/chain/balances";
import { and, asc, count, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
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
const tokenOf = (stream: string) => stream.slice("token:".length) as Address;
const cursorOf = (token: Address) => eq(chainCursors.stream, tokenStream(token));

function createView(tx: Tx): TransferView {
  return {
    async stored(token) {
      const [cursor] = await tx.select().from(chainCursors).where(cursorOf(token));
      return cursor === undefined ? null : { from: cursor.summedUpTo ?? 0n, next: cursor.nextBlock };
    },

    async opening(token) {
      const { account, balance } = balanceCheckpoints;
      const rows = await tx.select({ account, balance }).from(balanceCheckpoints).where(eq(balanceCheckpoints.token, token));
      return new Map(rows.map((row) => [row.account, row.balance]));
    },

    async *transfers(token, from, to) {
      let after = { block: from, logIndex: -1 };
      for (;;) {
        const rows: Transfer[] = await tx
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
      const { token: name, blockNumber } = tokenTransfers;
      const [row] = await tx.select({ count: count() }).from(tokenTransfers).where(and(eq(name, token), gte(blockNumber, from), lt(blockNumber, to)));
      return row?.count ?? 0;
    },
  };
}

/** Keeps transfers in the schema that `db` looks in first. */
export function createTransferStore(db: Db): TransferStore {
  return {
    read: (work) => db.transaction((tx) => work(createView(tx)), { isolationLevel: "repeatable read", accessMode: "read only" }),

    async nextBlock(token) {
      const [cursor] = await db.select({ next: chainCursors.nextBlock }).from(chainCursors).where(cursorOf(token));
      return cursor?.next ?? null;
    },

    async nextBlocks(tokens) {
      const { stream, nextBlock } = chainCursors;
      const rows = await db.select({ stream, next: nextBlock }).from(chainCursors).where(inArray(stream, tokens.map(tokenStream)));
      return new Map(rows.map((row) => [tokenOf(row.stream), row.next]));
    },

    async start(token, block) {
      await db
        .insert(chainCursors)
        .values({ stream: tokenStream(token), startBlock: block, nextBlock: block })
        .onConflictDoNothing();
    },

    async append(parts, from, next) {
      return await db.transaction(async (tx) => {
        const { stream, nextBlock, firstTransfer } = chainCursors;
        const cursors = await tx
          .select({ stream, next: nextBlock })
          .from(chainCursors)
          .where(and(inArray(stream, [...parts.keys()].map(tokenStream)), gte(nextBlock, from)))
          .orderBy(asc(stream))
          .for("update");
        const found = cursors.map((cursor) => {
          const token = tokenOf(cursor.stream);
          return { ...cursor, token, transfers: (parts.get(token) ?? []).filter(({ block }) => block >= cursor.next) };
        });
        if (found.length > 0) {
          await tx.execute(sql`
            update ${chainCursors} set next_block = greatest(${nextBlock}, ${next}::bigint),
              first_transfer = coalesce(${firstTransfer}, part.first_transfer), updated_at = now()
            from unnest(
              ${sql.param(found.map((one) => one.stream))}::text[], ${sql.param(found.map(({ transfers }) => transfers[0]?.block ?? null))}::bigint[]
            ) as part (stream, first_transfer)
            where ${stream} = part.stream`);
        }
        const rows = found.flatMap(({ token, transfers }) =>
          transfers.map(({ block, logIndex, from: sender, to, amount }) => ({
            token, blockNumber: block, logIndex, fromAddress: sender, toAddress: to, amount,
          })));
        for (const part of chunk(rows)) await tx.insert(tokenTransfers).values(part).onConflictDoNothing();
        return new Set(found.map(({ token }) => token));
      });
    },

    async count(token, before) {
      const [row] = await db
        .select({ count: count() })
        .from(tokenTransfers)
        .where(and(eq(tokenTransfers.token, token), before === undefined ? undefined : lt(tokenTransfers.blockNumber, before)));
      return row?.count ?? 0;
    },

    async sizes() {
      const { rows } = await db.execute<TokenSize>(sql`
        select token, sum(transfers)::integer as transfers, sum(accounts)::integer as accounts from (
          select token, count(*) as transfers, 0 as accounts from ${tokenTransfers} group by token
          union all select token, 0, count(*) from ${balanceCheckpoints} group by token
        ) as parts
        group by token order by token`);
      return rows;
    },

    async startOfNewest(token, newest) {
      const [last] = await db
        .select({ block: tokenTransfers.blockNumber })
        .from(tokenTransfers)
        .where(eq(tokenTransfers.token, token))
        .orderBy(desc(tokenTransfers.blockNumber), desc(tokenTransfers.logIndex))
        .offset(newest)
        .limit(1);
      return last === undefined ? 0n : last.block + 1n;
    },

    async sumUp(token, block) {
      return await db.transaction(async (tx) => {
        // `append` and `forget` begin with this row as well, so they wait until the sum is complete.
        const [cursor] = await tx.select().from(chainCursors).where(cursorOf(token)).for("update");
        if (cursor === undefined) return 0;
        if (block > (cursor.summedUpTo ?? 0n) && block <= cursor.nextBlock) {
          await tx.execute(sql`
            with old as (
              delete from ${tokenTransfers} where ${tokenTransfers.token} = ${token} and ${tokenTransfers.blockNumber} < ${block}
              returning from_address, to_address, amount
            ), sum_before as (
              delete from ${balanceCheckpoints} where ${balanceCheckpoints.token} = ${token} returning account, balance
            )
            insert into ${balanceCheckpoints} (token, block_number, account, balance)
            select ${token}, ${block}::bigint, account, sum(amount) from (
              select account, balance as amount from sum_before
              union all select to_address, amount from old
              union all select from_address, -amount from old
            ) as changes
            where account <> ${ZERO_ADDRESS}
            group by account having sum(amount) <> 0`);
          await tx.update(chainCursors).set({ summedUpTo: block }).where(cursorOf(token));
        }
        const [row] = await tx.select({ accounts: count() }).from(balanceCheckpoints).where(eq(balanceCheckpoints.token, token));
        return row?.accounts ?? 0;
      });
    },

    async forget(token) {
      await db.transaction(async (tx) => {
        await tx.delete(chainCursors).where(cursorOf(token));
        await tx.delete(tokenTransfers).where(eq(tokenTransfers.token, token));
        await tx.delete(balanceCheckpoints).where(eq(balanceCheckpoints.token, token));
      });
    },
  };
}
