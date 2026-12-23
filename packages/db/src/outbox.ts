import type { OutboxStore, OutboxTx } from "@azara/chain/tx";
import { and, asc, eq, gte, inArray, max, ne, or, sql } from "drizzle-orm";
import type { Db, Tx } from "./client.ts";
import { outboxTxs } from "./schema.ts";

type Row = typeof outboxTxs.$inferSelect;

/** One that failed on chain has used up its nonce as well. One that was never sent has none. */
const wasMined = inArray(outboxTxs.status, ["confirmed", "failed"]);

function toOutboxTx(row: Row): OutboxTx {
  const { id, sender, purpose, toAddress: to, data, value, status, nonce, txHash: hash, raw, sentAt, createdAt, error } = row;
  return { id, sender, purpose, to, data, value, status, nonce, hash, raw, sentAt, createdAt, error };
}

/**
 * Keeps transactions in the schema that `db` looks in first. Given a database transaction,
 * it stores an intent together with whatever else that one writes, or not at all.
 */
export function createOutboxStore(db: Db | Tx): OutboxStore {
  const change = async (id: bigint, values: Partial<Row>) => {
    // What is on chain stays confirmed, whatever a process that has lost its lock makes of it.
    await db.update(outboxTxs).set({ ...values, updatedAt: sql`now()` }).where(and(eq(outboxTxs.id, id), ne(outboxTxs.status, "confirmed")));
  };
  return {
    async enqueue(sender, { purpose, to, data, value = 0n }) {
      const unsent = { nonce: null, txHash: null, raw: null, sentAt: null, error: null, createdAt: sql`now()` };
      await db
        .insert(outboxTxs)
        .values({ sender, purpose, toAddress: to, data, value })
        .onConflictDoUpdate({
          target: outboxTxs.purpose,
          set: { sender, toAddress: to, data, value, status: "queued", ...unsent },
          setWhere: or(eq(outboxTxs.status, "failed"), and(ne(outboxTxs.sender, sender), ne(outboxTxs.status, "confirmed"))),
        });
      const [row] = await db.select({ id: outboxTxs.id }).from(outboxTxs).where(eq(outboxTxs.purpose, purpose));
      if (row === undefined) throw new Error(`the intent ${purpose} was not stored`);
      return row.id;
    },
    async open(sender) {
      const rows = await db
        .select()
        .from(outboxTxs)
        .where(and(eq(outboxTxs.sender, sender), inArray(outboxTxs.status, ["queued", "sent"])))
        // A sent transaction holds a nonce, so it comes before anything that still needs one. A lower nonce
        // has to be mined first. It can belong to a later row, when the earlier one had to wait for its fee.
        .orderBy(sql`${outboxTxs.status} = 'queued'`, asc(outboxTxs.nonce), asc(outboxTxs.id));
      return rows.map(toOutboxTx);
    },
    async find(purpose) {
      const [row] = await db.select().from(outboxTxs).where(eq(outboxTxs.purpose, purpose));
      return row === undefined ? null : toOutboxTx(row);
    },
    async lastNonce(sender) {
      const [row] = await db
        .select({ nonce: max(outboxTxs.nonce) })
        .from(outboxTxs)
        .where(and(eq(outboxTxs.sender, sender), wasMined));
      return row?.nonce ?? null;
    },
    async minedSince(sender, nonce) {
      const rows = await db
        .select()
        .from(outboxTxs)
        .where(and(eq(outboxTxs.sender, sender), wasMined, gte(outboxTxs.nonce, nonce)))
        .orderBy(asc(outboxTxs.nonce));
      return rows.map(toOutboxTx);
    },
    markQueued: (id) => change(id, { status: "queued", nonce: null, txHash: null, raw: null, sentAt: null }),
    async markSent(id, { nonce, hash, raw }) {
      // A process can lose its lock while it signs. Only one of the two gets past this point.
      const taken = await db
        .update(outboxTxs)
        .set({ status: "sent", nonce, txHash: hash, raw, sentAt: new Date(), updatedAt: sql`now()` })
        .where(and(eq(outboxTxs.id, id), eq(outboxTxs.status, "queued")))
        .returning({ id: outboxTxs.id });
      if (taken.length !== 1) throw new Error(`transaction ${id} was sent by another process`);
    },
    markConfirmed: (id, { gasUsed, feePaid }) => change(id, { status: "confirmed", gasUsed, feePaid }),
    markFailed: (id, error) => change(id, { status: "failed", error }),
    async markResent(id) {
      await db
        .update(outboxTxs)
        .set({ status: "sent", sentAt: sql`now()`, error: null, updatedAt: sql`now()` })
        .where(and(eq(outboxTxs.id, id), wasMined));
    },
  };
}
