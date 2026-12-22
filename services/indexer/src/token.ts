// Reads the history of every token whose holders get paid.
import type { TransferStore } from "@azara/chain/balances";
import type { BlockTime } from "@azara/chain/blocks";
import { creationBlock } from "@azara/chain/explorer";
import type { Explorer } from "@azara/chain/explorer";
import { readToken } from "@azara/chain/token";
import { syncTransfers } from "@azara/chain/transfers";
import type { createKeeper } from "@azara/chain/transfers";
import type { Db } from "@azara/db";
import { distributors, epochs, factories, ledgers, policies, tokens } from "@azara/db/schema";
import { AzaraError, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import type { Logger, Watch } from "@azara/shared";
import { eq, sql } from "drizzle-orm";
import type { PublicClient } from "viem";

export type TokenContext = {
  db: Db;
  client: PublicClient;
  explorer: Explorer | null;
  store: TransferStore;
  keepFrom: ReturnType<typeof createKeeper>;
  watch: Watch;
  log: Logger;
};

/** How long one token may keep the others waiting. The next round goes on from where it stopped. */
const TURN_MS = 30_000;

/** Distributors whose publisher is, or was, the one that Azara runs. A key can be replaced by a newer one. */
const isServed = sql`${distributors.publisher} in (select ${factories.publisher} from ${factories})`;
const isOurs = sql`${epochs.publisher} in (select ${factories.publisher} from ${factories})`;
const isLost = sql`${epochs.dataHash} not in (select ${ledgers.dataHash} from ${ledgers})`;

/**
 * Tokens in the current or the next policy of a distributor that Azara's publisher serves,
 * and in epochs whose ledger was lost and has to be computed again. One with too many
 * holders is left out.
 */
export async function followedTokens(db: Db): Promise<Address[]> {
  const { rows } = await db.execute<{ token: Address }>(sql`
    with used as (
      select ${distributors.policyHash} as policy from ${distributors} where ${isServed}
      union
      select ${distributors.pendingPolicy} ->> 'policyHash' from ${distributors} where ${isServed}
      union
      select ${epochs.policyHash} from ${epochs} where ${isOurs} and ${epochs.status} <> 'cancelled' and ${isLost}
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
 * The first block whose balances may still be needed: for the next period of a distributor,
 * also one that nobody has created yet, for an epoch that can still be cancelled, or for one
 * whose ledger is missing.
 */
export async function neededFrom({ db, keepFrom }: Pick<TokenContext, "db" | "keepFrom">, token: Address, safe: BlockTime): Promise<bigint> {
  const { rows } = await db.execute<{ time: string | null; block: string | null }>(sql`
    select
      (select min(${distributors.nextPeriodStart}) from ${distributors}
        join ${policies} on ${policies.hash} in (${distributors.policyHash}, ${distributors.pendingPolicy} ->> 'policyHash')
        where ${isServed} and ${policies.body} ->> 'token' = ${token})::text as time,
      (select min(${epochs.startBlock}) from ${epochs}
        join ${policies} on ${policies.hash} = ${epochs.policyHash}
        where ${isOurs} and ${policies.body} ->> 'token' = ${token} and ${epochs.status} <> 'cancelled'
          and (${epochs.status} = 'proposed' or ${epochs.claimableAt} > ${safe.timestamp} or ${isLost}))::text as block`);
  const [{ time, block } = { time: null, block: null }] = rows;
  const byTime = await keepFrom(time === null ? safe.timestamp : BigInt(time), safe);
  return block !== null && BigInt(block) < byTime ? BigInt(block) : byTime;
}

/** Reads every followed token up to the safe block. A token that fails doesn't stop the others. */
export async function syncTokens(context: TokenContext, safe: BlockTime, signal: AbortSignal): Promise<void> {
  const { db, client, store, explorer, watch, log } = context;
  await describeTokens(context);
  for (const token of await followedTokens(db)) {
    signal.throwIfAborted();
    const turn = AbortSignal.timeout(TURN_MS);
    try {
      await syncTransfers(client, store, token, {
        toBlock: safe.number,
        creationBlock: () => creationBlock(client, token, explorer),
        neededFrom: () => neededFrom(context, token, safe),
        signal: AbortSignal.any([signal, turn]),
      });
      watch.worked(token);
    } catch (error) {
      if (signal.aborted) throw error;
      if (turn.aborted) continue;
      log.warn({ err: error, token }, "could not read the transfers of a token");
      watch.failed(token, `the transfers of ${token} could not be read for minutes`, { reason: String(error) });
      await giveUpOn(context, token, error);
    }
  }
}

/** Stops following a token with more holders than a ledger can list. */
export async function giveUpOn({ db, store }: Pick<TokenContext, "db" | "store">, token: Address, error: unknown): Promise<void> {
  if (!(error instanceof AzaraError) || error.code !== "CAPACITY_EXCEEDED") return;
  await db.update(tokens).set({ status: "over_capacity", checkedAt: sql`now()` }).where(eq(tokens.address, token));
  await store.forget(token);
}

/**
 * Stores the names of tokens that appear for the first time, as payout asset or in a policy.
 * An address that gave no usable answer is asked again after a day.
 */
async function describeTokens({ db, client, log }: TokenContext): Promise<void> {
  const { rows } = await db.execute<{ address: Address }>(sql`
    select address from (
      select ${distributors.asset} as address from ${distributors}
      union
      select ${policies.body} ->> 'token' from ${policies} where ${policies.body} ->> 'mode' = 'holders-twab'
    ) as used
    where address <> ${ZERO_ADDRESS} and address not in (
      select ${tokens.address} from ${tokens} where ${tokens.symbol} <> '?' or ${tokens.checkedAt} > now() - interval '1 day'
    )`);
  for (const { address } of rows) {
    try {
      const info = await readToken(client, address);
      const values = { ...(info ?? { symbol: "?", name: address, decimals: 0 }), status: info === null ? "unreliable" : "ok" } as const;
      await db
        .insert(tokens)
        .values({ address, ...values })
        .onConflictDoUpdate({ target: tokens.address, set: { ...values, checkedAt: sql`now()` } });
    } catch (error) {
      log.warn({ err: error, token: address }, "could not ask a token for its name");
    }
  }
}
