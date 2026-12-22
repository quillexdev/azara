// Reads the history of every token whose holders get paid.
import type { TransferStore } from "@azara/chain/balances";
import type { BlockFinder, BlockTime } from "@azara/chain/blocks";
import { weighAmount } from "@azara/chain/config";
import type { ChainConfig } from "@azara/chain/config";
import { creationBlock } from "@azara/chain/explorer";
import type { Explorer } from "@azara/chain/explorer";
import { readToken } from "@azara/chain/token";
import { isRecent, moneyBehind, storeLimits, syncInTurns, TokenTooLarge } from "@azara/chain/transfers";
import type { createKeeper, Payer } from "@azara/chain/transfers";
import type { TokenRounds } from "@azara/chain/turns";
import type { Db } from "@azara/db";
import { distributors, epochs, factories, ledgers, policies, tokens } from "@azara/db/schema";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import type { Logger, Watch } from "@azara/shared";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { PublicClient } from "viem";

export type TokenContext = {
  db: Db;
  client: PublicClient;
  config: Pick<ChainConfig, "assets" | "maxTransfers" | "maxRecipients">;
  explorer: Explorer | null;
  store: TransferStore;
  finder: BlockFinder;
  keepFrom: ReturnType<typeof createKeeper>;
  /** When a token was read again because a distributor with money had lost its start. See `readLostAgain`. */
  readAgain: Map<Address, number>;
  rounds: TokenRounds;
  watch: Watch;
  log: Logger;
};

/** Distributors that Azara pays out for. Their publisher is, or was, the one that it runs, because a key can be replaced. */
const isServed = ({ assets }: TokenContext["config"]): SQL =>
  sql`(${distributors.publisher} in (select ${factories.publisher} from ${factories}) and ${inArray(distributors.asset, assets.map(({ address }) => address))})`;
/** Joins the current and the next policy of each distributor. */
const isPolicyOf = sql`${policies.hash} in (${distributors.policyHash}, ${distributors.pendingPolicy} ->> 'policyHash')`;
const isOurs = sql`${epochs.publisher} in (select ${factories.publisher} from ${factories})`;
const isLost = sql`${epochs.dataHash} not in (select ${ledgers.dataHash} from ${ledgers})`;

/**
 * Tokens in the current or the next policy of a distributor that Azara's publisher serves,
 * and in epochs whose ledger was lost and has to be computed again. One that takes too much
 * space is left out.
 */
export async function followedTokens({ db, config }: Pick<TokenContext, "db" | "config">): Promise<Address[]> {
  const { rows } = await db.execute<{ token: Address }>(sql`
    with used as (
      select ${distributors.policyHash} as policy from ${distributors} where ${isServed(config)}
      union
      select ${distributors.pendingPolicy} ->> 'policyHash' from ${distributors} where ${isServed(config)}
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
export async function neededFrom(
  { db, config, keepFrom }: Pick<TokenContext, "db" | "config" | "keepFrom">, token: Address, safe: BlockTime,
): Promise<bigint> {
  const { rows } = await db.execute<{ time: string | null; block: string | null }>(sql`
    select
      (select min(${distributors.nextPeriodStart}) from ${distributors}
        join ${policies} on ${isPolicyOf}
        where ${isServed(config)} and ${policies.body} ->> 'token' = ${token})::text as time,
      (select min(${epochs.startBlock}) from ${epochs}
        join ${policies} on ${policies.hash} = ${epochs.policyHash}
        where ${isOurs} and ${policies.body} ->> 'token' = ${token} and ${epochs.status} <> 'cancelled'
          and (${epochs.status} = 'proposed' or ${epochs.claimableAt} > ${safe.timestamp} or ${isLost}))::text as block`);
  const [{ time, block } = { time: null, block: null }] = rows;
  const byTime = await keepFrom(time === null ? safe.timestamp : BigInt(time), safe);
  return block !== null && BigInt(block) < byTime ? BigInt(block) : byTime;
}

/** The distributors that pay the holders of each token, with the money in them as parts of the limits per epoch. */
export async function readPayers({ db, client, config }: Pick<TokenContext, "db" | "client" | "config">, safe: BlockTime): Promise<Map<Address, Payer[]>> {
  const rows = await db
    .selectDistinct({
      distributor: distributors.address, asset: distributors.asset, token: sql<Address>`${policies.body} ->> 'token'`, next: distributors.nextPeriodStart,
      last: { status: epochs.status, periodStart: epochs.periodStart, claimableAt: epochs.claimableAt, proposedAt: epochs.proposedAt, total: epochs.total },
    })
    .from(distributors)
    .innerJoin(policies, isPolicyOf)
    .leftJoin(epochs, and(eq(epochs.distributor, distributors.address), eq(epochs.id, distributors.epochCount), ne(epochs.status, "cancelled")))
    .where(and(isServed(config), sql`${policies.body} ->> 'mode' = 'holders-twab'`));
  const amounts = await client.multicall({
    contracts: rows.map(({ distributor }) => ({ abi: distributorAbi, address: distributor, functionName: "available" }) as const),
  });
  const payers = new Map<Address, Payer[]>();
  for (const [i, { asset, token, next, last }] of rows.entries()) {
    const canBeCancelled = last !== null && (last.status === "proposed" || (last.claimableAt ?? 0n) > safe.timestamp);
    const paid = last !== null && isRecent(last.proposedAt, safe.timestamp) ? last.total : 0n;
    const payer = { since: canBeCancelled ? last.periodStart : next, money: weighAmount(config, asset, (amounts[i]?.result ?? 0n) + paid) };
    payers.set(token, [...(payers.get(token) ?? []), payer]);
  }
  return payers;
}

/** Reads the followed tokens up to the safe block. One that fails doesn't stop the others. */
export async function syncTokens(context: TokenContext, safe: BlockTime, signal: AbortSignal): Promise<void> {
  const { db, client, config, store, explorer, rounds, watch, log } = context;
  await describeTokens(context);
  // One that took too much space gets another chance after a day.
  await db
    .update(tokens)
    .set({ status: "ok" })
    .where(and(eq(tokens.status, "over_capacity"), sql`${tokens.checkedAt} < now() - interval '1 day'`));
  const followed = await followedTokens(context);
  const [next, payers] = [await store.nextBlocks(followed), await readPayers(context, safe)];
  const candidates = followed.map((token) => ({ token, next: next.get(token) ?? null, money: moneyBehind(payers, token) }));
  await syncInTurns(client, store, candidates, rounds, {
    toBlock: safe.number,
    creationBlock: (token) => creationBlock(client, token, explorer),
    neededFrom: (token) => neededFrom(context, token, safe),
    payers: () => readPayers(context, safe),
    limits: storeLimits(config),
    signal,
    report: async (token, error) => {
      if (error === null) {
        watch.worked(token);
        return;
      }
      log.warn({ err: error, token }, "could not read the transfers of a token");
      watch.failed(token, `the transfers of ${token} could not be read for minutes`, { reason: String(error) });
      await giveUpOn(context, error);
    },
  });
}

/** Stops following the token that takes too much space. */
export async function giveUpOn({ db, store }: Pick<TokenContext, "db" | "store">, error: unknown): Promise<void> {
  if (!(error instanceof TokenTooLarge)) return;
  await db.update(tokens).set({ status: "over_capacity", checkedAt: sql`now()` }).where(eq(tokens.address, error.token));
  await store.forget(error.token);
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
