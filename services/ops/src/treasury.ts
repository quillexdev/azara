// The Treasury pays for everything, and it has only one door: this one. Whatever is sent
// passes the same check right before it is signed. Its first transactions belong to the
// contracts whose addresses were announced, and its ETH only goes to wallets of Azara and into
// distributors that it has created itself.
import { Outbox } from "@azara/chain/tx";
import type { OutboxTx, TxIntent } from "@azara/chain/tx";
import type { ChainConfig } from "@azara/chain/config";
import { createOutboxStore } from "@azara/db";
import type { Database } from "@azara/db";
import { outboxTxs } from "@azara/db/schema";
import { distributorAbi, factoryAbi } from "@azara/protocol/abi";
import type { Address, Hex } from "@azara/protocol";
import { pause } from "@azara/shared";
import type { Logger } from "@azara/shared";
import { and, eq, gte, inArray, ne, sql, sum } from "drizzle-orm";
import { parseEventLogs } from "viem";
import type { LocalAccount, PublicClient } from "viem";
import { lowercase } from "./context.ts";
import type { Operators } from "./context.ts";
import { planContracts } from "./contracts/plan.ts";
import type { ContractPlan } from "./contracts/plan.ts";
import { operatorNeeds, readGasPrices } from "./gas.ts";

const SETTLE_WITHIN_MS = 5 * 60_000;
/** A receipt takes a second or two. After this long, the same bytes are sent once more. */
const RECEIPT_WAIT_MS = 5_000;
/** An RPC that is behind may not know a receipt yet that exists. */
const RECEIPT_TIMEOUT_MS = 60_000;
const TRY_AGAIN_MS = 2_000;

/** An operator holds gas for this many days at most, and gets no more than that within a week. Whoever steals its key gets no more either. */
export const MOST_GAS_DAYS = 30n;

const FUND = ":fund";
/** The names of the two transactions that create a distributor and pay into it. The second one may pay no other. */
export const purposesOf = (name: string) => ({ create: `${name}:create`, fund: `${name}${FUND}` });
/**
 * The name of a transaction that gives gas. It says which one it will be, so that a run after a
 * crash finds it again. A new Treasury uses the same nonces once more, so it has to be named as well.
 */
export const gasPurpose = (treasury: Address, nonce: number, to: Address) => `gas:${to}:${treasury}:${nonce}`;

/** A transaction that is on chain and did what it should. */
export type SettledTx = OutboxTx & { hash: Hex };

export type Treasury = {
  address: Address;
  plan: ContractPlan;
  find(purpose: string): Promise<OutboxTx | null>;
  /** What an account has got from this Treasury within the last week, in wei, not counting the transaction with this purpose. */
  givenLately(to: Address, besides: string): Promise<bigint>;
  /**
   * Sends a transaction and waits until it is on chain. When it was sent before, also by a
   * process that died, that one counts. Throws when it failed or takes too long. Then it can
   * still end up on chain if it was signed by then, but it is never signed later on its own.
   */
  send(intent: TxIntent): Promise<SettledTx>;
};

export type TreasuryOptions = {
  account: LocalAccount;
  operators: Operators;
  /** Test or canary wallets of this environment that may receive ETH too. */
  wallets?: readonly Address[];
  config: ChainConfig;
  client: PublicClient;
  database: Database;
  /** The most one transaction may cost, in wei. */
  maxFee: bigint;
  log: Logger;
  signal: AbortSignal;
};

/** Opens the Treasury for `use`. Only one process has it open at a time, others wait. */
export async function withTreasury<T>(options: TreasuryOptions, use: (treasury: Treasury) => Promise<T>): Promise<T> {
  const { account, client, config, database, log, maxFee } = options;
  const address = lowercase(account.address);
  const plan = planContracts(config.appEnv, address);
  return await database.withSingleton(
    "treasury",
    async (signal) => {
      const held = new Map<string, string>();
      const store = createOutboxStore(database.db);
      const givenLately = async (to: Address, besides: string): Promise<bigint> => {
        const [row] = await database.db.select({ value: sum(outboxTxs.value) }).from(outboxTxs).where(and(
          eq(outboxTxs.sender, address), eq(outboxTxs.toAddress, to), inArray(outboxTxs.status, ["sent", "confirmed"]),
          gte(outboxTxs.sentAt, sql`now() - interval '7 days'`), ne(outboxTxs.purpose, besides),
        ));
        return BigInt(row?.value ?? 0);
      };
      const outbox: Outbox = new Outbox({
        store, client, account, maxFee,
        receiptWaitMs: RECEIPT_WAIT_MS,
        refuse: (tx, nonce) => whyNot(options, plan, tx, nonce, { find: (purpose) => outbox.find(purpose), givenLately }),
        onEvent: (event) => {
          // One that is too expensive right now is tried again and again. Saying so once is enough.
          if (event.type !== "held" || !held.has(event.purpose)) log.info(event, `transaction ${event.type}`);
          if (event.type === "held") held.set(event.purpose, event.error);
          else held.delete(event.purpose);
        },
      });
      const sendNow = async (intent: TxIntent): Promise<SettledTx> => {
        const { purpose } = intent;
        // Whoever left something unsigned has given up, so it must not go out along with this
        // one. When it has the same purpose, what is wanted now takes its place.
        for (const tx of await store.open(address)) {
          if (tx.status === "queued") await store.markFailed(tx.id, "given up before it was signed");
        }
        await outbox.enqueue(intent);
        const deadline = Date.now() + SETTLE_WITHIN_MS;
        for (;;) {
          await outbox.pump(signal);
          const tx = await outbox.find(purpose);
          if (tx?.status === "confirmed" && tx.hash !== null) return { ...tx, hash: tx.hash };
          if (tx?.status === "failed") throw new Error(`${purpose} failed: ${tx.error ?? "no reason given"}`);
          signal.throwIfAborted();
          if (Date.now() > deadline) throw new Error(`${purpose} is not on chain yet: ${held.get(purpose) ?? "there is no receipt"}`);
          await pause(TRY_AGAIN_MS, signal);
        }
      };
      // Two at the same time would get the same nonce, so each one waits for the one before.
      let last: Promise<unknown> = Promise.resolve();
      const send = (intent: TxIntent): Promise<SettledTx> => {
        const turn = last.then(() => sendNow(intent));
        last = turn.catch(() => undefined);
        return turn;
      };
      return await use({ address, plan, find: (purpose) => outbox.find(purpose), givenLately, send });
    },
    {
      signal: options.signal,
      onWaiting: () => {
        log.info("another process uses the Treasury, waiting for it");
      },
    },
  );
}

/** Why the Treasury may not sign this transaction with this nonce. Null when it may. */
async function whyNot(
  options: TreasuryOptions, plan: ContractPlan, tx: OutboxTx, nonce: number, { find, givenLately }: Pick<Treasury, "find" | "givenLately">,
): Promise<string | null> {
  const { client, operators, wallets = [] } = options;
  const [factory] = plan;
  const planned = plan.find(({ purpose }) => purpose === tx.purpose);
  const owner = plan[nonce];
  if (planned !== owner) {
    return owner === undefined
      ? `transaction ${planned?.nonce ?? 0} of the Treasury was used for something else`
      : `transaction ${nonce} of the Treasury has to create ${owner.name}`;
  }
  if (planned === factory) return null;
  // A transaction that failed uses up its nonce as well, so the nonce alone proves nothing.
  if ((await client.getCode({ address: factory.address })) === undefined) return "the factory has to exist first";
  if (tx.value === 0n) return null;
  if (tx.to === null) return "a contract is created without ETH";

  const to = lowercase(tx.to);
  if (wallets.includes(to)) return null;
  if (to === operators.publisher || to === operators.attester) {
    const { publisher, attester } = operatorNeeds(await readGasPrices(client));
    const limit = MOST_GAS_DAYS * (to === operators.publisher ? publisher : attester);
    if ((await client.getBalance({ address: to })) + tx.value > limit) return `${to} would hold more than it needs in ${MOST_GAS_DAYS} days`;
    return (await givenLately(to, tx.purpose)) + tx.value <= limit ? null : `${to} would get gas for more than ${MOST_GAS_DAYS} days within a week`;
  }
  // The first payout of production comes from a distributor of the Treasury. Anybody can create one
  // in its name that pays somebody else, so its own transaction has to have created this one.
  const isDistributor = await client.readContract({ abi: factoryAbi, address: factory.address, functionName: "isDistributor", args: [to] });
  if (!isDistributor) return `${to} is not a wallet of this environment`;
  const issuer = await client.readContract({ abi: distributorAbi, address: to, functionName: "owner" });
  if (lowercase(issuer) !== lowercase(options.account.address)) return `${to} belongs to somebody else`;
  const creation = tx.purpose.endsWith(FUND) ? await find(purposesOf(tx.purpose.slice(0, -FUND.length)).create) : null;
  const created = creation?.status === "confirmed" && creation.hash !== null ? await createdIn(client, creation.hash) : null;
  return created === to ? null : `${to} was not created for this payment`;
}

/** The distributor that a transaction has created. Null when it was for something else. */
export async function createdIn(client: PublicClient, hash: Hex): Promise<Address | null> {
  const { logs } = await client.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
  const [created] = parseEventLogs({ abi: factoryAbi, eventName: "DistributorCreated", logs });
  return created === undefined ? null : lowercase(created.args.distributor);
}
