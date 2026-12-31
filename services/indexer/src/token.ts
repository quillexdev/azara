// Reads the history of every token whose holders get paid.
import type { TransferStore } from "@azara/chain/balances";
import type { BlockFinder, BlockTime } from "@azara/chain/blocks";
import { weighAmount } from "@azara/chain/config";
import type { ChainConfig } from "@azara/chain/config";
import { creationBlock } from "@azara/chain/explorer";
import type { Explorer } from "@azara/chain/explorer";
import { ask } from "@azara/chain/strangers";
import { decodeNumber, readToken } from "@azara/chain/token";
import type { TokenInfo } from "@azara/chain/token";
import { isRecent, moneyBehind, storeLimits, syncInTurns, TokenTooLarge } from "@azara/chain/transfers";
import type { createKeeper, Payer } from "@azara/chain/transfers";
import type { TokenRounds } from "@azara/chain/turns";
import { chunk } from "@azara/db";
import type { Db } from "@azara/db";
import { distributors, epochs, factories, ledgers, policies, tokens } from "@azara/db/schema";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import type { Logger, Watch } from "@azara/shared";
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { encodeFunctionData } from "viem";
import type { PublicClient } from "viem";

/** So many distributors say in one request what they have. */
const ASKED_AT_ONCE = 250;
/** A name costs two requests, and up to ten when a contract uses up all gas. Transfers need the same RPC. */
const NAMES_PER_ROUND = 30;
/** So long an address waits after the RPC has failed to ask it. */
const PAUSE_AFTER_FAILURE_MS = 3_600_000;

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
  /** When the RPC failed to ask an address for its name. A few contracts can cause that themselves. */
  unanswered: Map<Address, number>;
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

/**
 * The distributors that pay the holders of each token, with the money in them as parts of the limits per epoch.
 * One that doesn't answer has none. When the RPC fails, this fails as well, or no money at all would seem to wait.
 */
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
  const question = encodeFunctionData({ abi: distributorAbi, functionName: "available" });
  const amounts: (Hex | null)[] = [];
  for (const part of chunk(rows, ASKED_AT_ONCE)) {
    amounts.push(...(await ask(client, part.map(({ distributor }) => ({ to: distributor, data: question })))));
  }
  const payers = new Map<Address, Payer[]>();
  for (const [i, { asset, token, next, last }] of rows.entries()) {
    const canBeCancelled = last !== null && (last.status === "proposed" || (last.claimableAt ?? 0n) > safe.timestamp);
    const paid = last !== null && isRecent(last.proposedAt, safe.timestamp) ? last.total : 0n;
    const payer = { since: canBeCancelled ? last.periodStart : next, money: weighAmount(config, asset, (decodeNumber(amounts[i]) ?? 0n) + paid) };
    payers.set(token, [...(payers.get(token) ?? []), payer]);
  }
  return payers;
}

/** Reads the followed tokens up to the safe block. One that fails doesn't stop the others. Names can wait, so they come last. */
export async function syncTokens(context: TokenContext, safe: BlockTime, signal: AbortSignal): Promise<void> {
  const { db, client, config, store, explorer, rounds, watch, log } = context;
  // One that took too much space gets another chance after a day.
  const isDue = and(eq(tokens.status, "over_capacity"), sql`${tokens.checkedAt} < now() - interval '1 day'`);
  // An earlier version has also marked every address without an answer. The API would refuse those for good.
  const isMarkedInVain = and(eq(tokens.status, "unreliable"), eq(tokens.name, tokens.address), eq(tokens.decimals, 0));
  await db.update(tokens).set({ status: "ok" }).where(or(isDue, isMarkedInVain));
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
  await describeTokens(context, followed, signal);
}

/** Stops following the token that takes too much space. */
export async function giveUpOn({ db, store }: Pick<TokenContext, "db" | "store">, error: unknown): Promise<void> {
  if (!(error instanceof TokenTooLarge)) return;
  const set = { status: "over_capacity", checkedAt: sql`now()` } as const;
  await db
    .insert(tokens)
    .values({ ...nameless(error.token), ...set })
    .onConflictDoUpdate({ target: tokens.address, set });
  await store.forget(error.token);
}

/** What is stored for an address whose name nobody knows. */
const nameless = (address: Address): TokenInfo => ({ address, symbol: "?", name: address, decimals: 0 });

/**
 * Stores the names of tokens that appear for the first time, as payout asset or in a policy.
 * The status stays as it is, because a name doesn't say whether the balances of a token add up.
 */
async function describeTokens(context: TokenContext, followed: readonly Address[], signal: AbortSignal): Promise<void> {
  const { db, client, unanswered, log } = context;
  for (const address of await addressesToAsk(context, followed)) {
    signal.throwIfAborted();
    try {
      const info = (await readToken(client, address)) ?? nameless(address);
      await db
        .insert(tokens)
        .values(info)
        .onConflictDoUpdate({ target: tokens.address, set: { ...info, checkedAt: sql`now()` } });
      unanswered.delete(address);
    } catch (error) {
      log.warn({ err: error, token: address }, "could not ask a token for its name");
      unanswered.set(address, Date.now());
      return; // the RPC may be away, and then every further one would take minutes
    }
  }
}

/**
 * Whom to ask for a name in this round. Anybody can bring in as many addresses as they like, so only a few
 * get their turn: those that Azara pays with or follows come first, then whichever has waited longest. An
 * address whose name stays unknown is asked again after a day, then after about twice as long each time, and
 * after 30 days at the latest. A new distributor or policy that names it starts this anew. One that the RPC
 * has failed to ask comes after all others.
 */
async function addressesToAsk({ db, config, unanswered }: TokenContext, followed: readonly Address[]): Promise<Address[]> {
  const ours = [...config.assets.map(({ address }) => address), ...followed];
  const failed = [...unanswered.keys()];
  const resting = [...unanswered].flatMap(([address, at]) => (Date.now() - at < PAUSE_AFTER_FAILURE_MS ? [address] : []));
  const isIn = (list: readonly Address[]) => sql`address = any(${sql.param(list)}::text[])`;
  const { rows } = await db.execute<{ address: Address }>(sql`
    with named as (
      select ${distributors.asset} as address, to_timestamp(${distributors.createdTime}) as at from ${distributors}
      union all
      select ${policies.body} ->> 'token', ${policies.createdAt} from ${policies} where ${policies.body} ->> 'mode' = 'holders-twab'
    ), waiting as (
      select named.address, min(at) as since,
        checked_at + least(greatest(checked_at - max(at), interval '0') + interval '1 day', interval '30 days') as due
      from named left join ${tokens} on ${tokens.address} = named.address
      where named.address <> ${ZERO_ADDRESS} and coalesce(${tokens.symbol}, '?') = '?'
      group by named.address, checked_at
    )
    select address from waiting
    where (due is null or due <= now()) and not ${isIn(resting)}
    order by ${isIn(failed)}, ${isIn(ours)} desc, coalesce(due, since), address
    limit ${NAMES_PER_ROUND}`);
  return rows.map(({ address }) => address);
}
