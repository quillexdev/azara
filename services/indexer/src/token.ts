// Reads the history of every token whose holders get paid.
import type { TransferStore } from "@azara/chain/balances";
import { firstBlockAtOrAfter } from "@azara/chain/blocks";
import type { BlockTime } from "@azara/chain/blocks";
import { creationBlock } from "@azara/chain/explorer";
import type { Explorer } from "@azara/chain/explorer";
import { readToken } from "@azara/chain/token";
import { syncTransfers } from "@azara/chain/transfers";
import type { Db } from "@azara/db";
import { distributors, epochs, factories, ledgers, policies, tokens } from "@azara/db/schema";
import { AzaraError, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import type { Logger } from "@azara/shared";
import { eq, sql } from "drizzle-orm";
import type { PublicClient } from "viem";

export type TokenContext = { db: Db; client: PublicClient; explorer: Explorer | null; log: Logger; signal: AbortSignal };

/** How long one token may keep the others waiting. The next round goes on from where it stopped. */
const TURN_MS = 30_000;

/**
 * Tokens in the current or the next policy of a distributor that Azara's publisher serves,
 * and in epochs whose ledger was lost and has to be computed again. One that was too busy
 * to follow is left out.
 */
export async function followedTokens(db: Db): Promise<Address[]> {
  const { rows } = await db.execute<{ token: Address }>(sql`
    with used as (
      select ${distributors.policyHash} as policy from ${distributors}
      join ${factories} on ${factories.address} = ${distributors.factory} and ${factories.publisher} = ${distributors.publisher}
      union
      select ${distributors.pendingPolicy} ->> 'policyHash' from ${distributors}
      join ${factories} on ${factories.address} = ${distributors.factory} and ${factories.publisher} = ${distributors.publisher}
      union
      select ${epochs.policyHash} from ${epochs}
      join ${distributors} on ${distributors.address} = ${epochs.distributor}
      join ${factories} on ${factories.address} = ${distributors.factory} and ${factories.publisher} = ${epochs.publisher}
      where ${epochs.status} <> 'cancelled' and ${epochs.dataHash} not in (select ${ledgers.dataHash} from ${ledgers})
    )
    select distinct ${policies.body} ->> 'token' as token
    from ${policies} join used on used.policy = ${policies.hash}
    where ${policies.body} ->> 'mode' = 'holders-twab' and ${policies.body} ->> 'token' not in (
      select ${tokens.address} from ${tokens} where ${tokens.status} = 'over_capacity'
    )
    order by 1`);
  return rows.map(({ token }) => token);
}

/**
 * The first block whose balances may still be needed: for the next period of a
 * distributor, for an epoch that can still be cancelled, or for one whose ledger is missing.
 */
export async function neededFrom(db: Db, client: PublicClient, token: Address, safe: BlockTime): Promise<bigint> {
  const { rows } = await db.execute<{ time: string | null; block: string | null }>(sql`
    with served as (
      select ${distributors.nextPeriodStart} as next_start, ${distributors.policyHash} as policy,
        ${distributors.pendingPolicy} ->> 'policyHash' as next_policy
      from ${distributors}
      join ${factories} on ${factories.address} = ${distributors.factory} and ${factories.publisher} = ${distributors.publisher}
    )
    select
      (select min(next_start) from served
        join ${policies} on ${policies.hash} in (policy, next_policy)
        where ${policies.body} ->> 'token' = ${token})::text as time,
      (select min(${epochs.startBlock}) from ${epochs}
        join ${distributors} on ${distributors.address} = ${epochs.distributor}
        join ${factories} on ${factories.address} = ${distributors.factory} and ${factories.publisher} = ${epochs.publisher}
        join ${policies} on ${policies.hash} = ${epochs.policyHash}
        where ${policies.body} ->> 'token' = ${token} and ${epochs.status} <> 'cancelled'
          and (${epochs.status} = 'proposed' or ${epochs.claimableAt} > ${safe.timestamp}
            or ${epochs.dataHash} not in (select ${ledgers.dataHash} from ${ledgers})))::text as block`);
  const [row] = rows;
  const time = row?.time === undefined || row.time === null ? safe.timestamp : BigInt(row.time);
  const byTime = time >= safe.timestamp ? safe.number : await firstBlockAtOrAfter(client, time);
  const byEpoch = row?.block === undefined || row.block === null ? byTime : BigInt(row.block);
  return byEpoch < byTime ? byEpoch : byTime;
}

/** Reads every followed token up to the safe block. A token that fails doesn't stop the others. */
export async function syncTokens(context: TokenContext, store: TransferStore, safe: BlockTime): Promise<void> {
  const { db, client, explorer, log, signal } = context;
  await describeTokens(db, client);
  for (const token of await followedTokens(db)) {
    signal.throwIfAborted();
    const turn = AbortSignal.timeout(TURN_MS);
    try {
      await syncTransfers(client, store, token, {
        toBlock: safe.number,
        creationBlock: () => creationBlock(client, token, explorer),
        neededFrom: () => neededFrom(db, client, token, safe),
        signal: AbortSignal.any([signal, turn]),
      });
    } catch (error) {
      if (signal.aborted) throw error;
      if (turn.aborted) continue;
      await giveUpOn(db, store, token, error);
      log.warn({ err: error, token }, "could not read the transfers of a token");
    }
  }
}

/** Marks a token whose problem another attempt would not solve. */
export async function giveUpOn(db: Db, store: TransferStore, token: Address, error: unknown): Promise<void> {
  const status = !(error instanceof AzaraError)
    ? null
    : error.code === "CAPACITY_EXCEEDED"
      ? "over_capacity"
      : error.code === "RECONCILIATION_FAILED"
        ? "unreliable"
        : null;
  if (status === null) return;
  await db.update(tokens).set({ status, checkedAt: sql`now()` }).where(eq(tokens.address, token));
  if (status === "over_capacity") await store.forget(token);
}

/** Stores the names of tokens that appear for the first time, as payout asset or in a policy. */
async function describeTokens(db: Db, client: PublicClient): Promise<void> {
  const { rows } = await db.execute<{ address: Address }>(sql`
    select address from (
      select ${distributors.asset} as address from ${distributors}
      union
      select ${policies.body} ->> 'token' from ${policies} where ${policies.body} ->> 'mode' = 'holders-twab'
    ) as used
    where address <> ${ZERO_ADDRESS} and address not in (select ${tokens.address} from ${tokens})`);
  for (const { address } of rows) {
    const info = await readToken(client, address);
    const values = info ?? { address, symbol: "?", name: address, decimals: 0 };
    await db.insert(tokens).values({ ...values, status: info === null ? "unreliable" : "ok" }).onConflictDoNothing();
  }
}
