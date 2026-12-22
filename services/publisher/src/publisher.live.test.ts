import { gunzipSync } from "node:zlib";
import { BlockFinder, blockTime, firstBlockAtOrAfter } from "@azara/chain/blocks";
import type { ChainConfig } from "@azara/chain/config";
import { ATTESTER, DEPLOYER, deployAzara, ISSUER, PUBLISHER } from "@azara/chain/testing/azara";
import type { Azara, NewDistributor } from "@azara/chain/testing/azara";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { Outbox } from "@azara/chain/tx";
import { createOutboxStore, createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { epochJobs, epochs, ledgers, outboxTxs, payouts, policies, tokens } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { canonicalizePolicy, computeEpoch, hashPolicy, proofAt, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, FixedPolicy, Hex, HoldersPolicy, Policy } from "@azara/protocol";
import { distributorAbi, splitterAbi } from "@azara/protocol/abi";
import { createLogger } from "@azara/shared";
import { and, asc, eq, sql } from "drizzle-orm";
import { encodeFunctionData, parseAbi } from "viem";
import type { PublicClient } from "viem";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { registerFactory } from "../../indexer/src/factory.ts";
import { createTestIndexer } from "../../indexer/src/testing/index.ts";
import { createRound } from "./round.ts";
import { createSpace } from "./space.ts";
import { refuseLate } from "./submit.ts";
import type { Publisher } from "./submit.ts";
import { checkProposals } from "./upkeep.ts";
import type { Strangers } from "./upkeep.ts";

const ETHER = 10n ** 18n;
const PERIOD = 3_600n;
const { signal } = new AbortController();
const log = createLogger("publisher", "test", "0000000");
log.level = "silent";

let chain: TestChain;
const opened: TestDatabase[] = [];

beforeAll(async () => {
  chain = await startChain();
});
afterAll(async () => {
  await Promise.all(opened.map(({ drop }) => drop()));
  chain.stop();
});

function configFor(factory: Address, assets: Address[] = []): ChainConfig {
  return {
    appEnv: "rehearsal", chainId: 46_630, factory, allowedPeriods: [PERIOD], safeMode: { kind: "age", seconds: 0n },
    explorerUrl: null, explorerApiUrl: null, requestsPerSecond: 1_000, maxTransfers: 500_000, maxRecipients: 100_000,
    assets: [ZERO_ADDRESS, ...assets].map((address) => ({ address, symbol: "X", name: "X", decimals: 18, maxPool: 2n * ETHER })),
  };
}

type Options = { db?: Db; client?: PublicClient; assets?: Address[]; slotSeconds?: bigint; gigabytes?: number; maxTransfers?: number; maxRecipients?: number };

/** A database with the indexer and the publisher at work, as after a fresh start. */
async function start(azara: Azara, options: Options = {}) {
  const client = options.client ?? chain.reader;
  let { db } = options;
  if (db === undefined) {
    const database = await createTestDatabase(inject("postgresPort"));
    opened.push(database);
    ({ db } = database.app);
    await registerFactory({ db, client: chain.reader, explorer: null }, 46_630, azara.factory);
  }
  const { maxTransfers = 500_000, maxRecipients = 100_000 } = options;
  const config = { ...configFor(azara.factory, options.assets), maxTransfers, maxRecipients };
  const alerts: string[] = [];
  const store = createTransferStore(db);
  const outbox = new Outbox({ store: createOutboxStore(db), client, account: chain.account(PUBLISHER), maxFee: ETHER, receiptWaitMs: 500 });
  const context: Publisher = {
    db, client, config, outbox, log, finder: new BlockFinder(client), publicApiUrl: "https://api.example", space: createSpace(db, options.gigabytes ?? 100),
    alert: (code) => alerts.push(code),
  };
  const publish = createRound(context, { slotSeconds: options.slotSeconds ?? 1n });
  const index = createTestIndexer({ db, client: chain.reader, config, log });
  return {
    db, alerts, store, index, outbox, context,
    /** One round of the publisher, between two looks of the indexer. */
    round: async () => {
      await index();
      await publish(signal);
      await index();
    },
    publish: () => publish(signal),
    jobs: (distributor: Address) => db.select().from(epochJobs).where(eq(epochJobs.distributor, distributor)).orderBy(asc(epochJobs.periodStart)),
    epochs: (distributor: Address) => db.select().from(epochs).where(eq(epochs.distributor, distributor)).orderBy(asc(epochs.id)),
  };
}

const shares = (count: number) =>
  Array.from({ length: count }, (_, i): FixedPolicy["shares"][number] => ({ account: `0x${(i + 1).toString(16).padStart(40, "0")}`, share: String(i + 1) }));

const fixed = (change: Partial<FixedPolicy> = {}): Policy => ({
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "fixed-split", shares: shares(5),
  periodSeconds: String(PERIOD), minPool: "1000", minAmount: "0", ...change,
});

const holders = (token: Address, change: Partial<HoldersPolicy> = {}): Policy => ({
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "holders-twab", token, exclude: [],
  periodSeconds: String(PERIOD), minPool: "1000", minAmount: "0", ...change,
});

async function savePolicy(db: Db, policy: Policy): Promise<void> {
  await db.insert(policies).values({ hash: hashPolicy(policy), body: policy, canonical: canonicalizePolicy(policy) }).onConflictDoNothing();
}

/** A distributor whose first period starts now, with money in it. */
async function open(azara: Azara, db: Db, policy: Policy, options: Partial<NewDistributor> & { fund?: bigint } = {}) {
  const { fund = ETHER, ...rest } = options;
  await savePolicy(db, policy);
  const created = await azara.createDistributor({ policyHash: hashPolicy(policy), startAt: await chain.now(), ...rest });
  if (fund > 0n) await chain.send(7, created.address, "0x", fund);
  return created;
}

/** Ignores the pause after a failure. */
const hurry = (db: Db) => db.update(epochJobs).set({ nextRunAt: new Date(0) });

const readEpoch = (address: Address, id: bigint) =>
  chain.client.readContract({ abi: distributorAbi, address, functionName: "epoch", args: [id] });
const transactionsOf = (index: number) => chain.client.getTransactionCount({ address: chain.address(index) });

describe("an epoch", () => {
  it("is proposed, confirmed and claimed with what the publisher stored", async () => {
    const azara = await deployAzara(chain);
    const { db, round, jobs, alerts } = await start(azara);
    const { address } = await open(azara, db, fixed());
    await round();
    expect(await jobs(address)).toEqual([]);

    await chain.wait(PERIOD);
    await round();
    const onChain = await readEpoch(address, 1n);
    expect(await jobs(address)).toMatchObject([{ state: "built", epochId: 1, dataHash: onChain.dataHash }]);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "proposed" }]);
    const [ledger] = await db.select().from(ledgers);
    if (ledger === undefined) throw new Error("no ledger was stored");
    const bytes = new Uint8Array(gunzipSync(ledger.bodyGzip));
    const result = computeEpoch(bytes);
    expect(bytes).toHaveLength(ledger.rawBytes);
    expect(result).toMatchObject({ dataHash: onChain.dataHash, root: onChain.root, total: onChain.total });

    await azara.attest(address, 1n, onChain);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "proposed" }]);
    await chain.wait(20);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "done" }]);
    const tree = { ...result.tree, nodes: new Uint8Array(ledger.tree) };
    for (const { account, amount, treeIndex } of await db.select().from(payouts)) {
      await azara.call(9, address, distributorAbi, "claim", [1n, account, amount, proofAt(tree, treeIndex)]);
      expect(await chain.client.getBalance({ address: account })).toBe(amount);
    }
    expect(alerts).toEqual([]);
  });

  it("shares by balance over time, so that a purchase at the last moment earns next to nothing", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs } = await start(azara);
    const token = await azara.deployToken("StagingToken");
    for (const holder of [4, 5]) await azara.mint(token, chain.address(holder), 1_000n * ETHER);
    const { address } = await open(azara, db, holders(token, { exclude: [chain.address(4)] }));
    await round();
    await azara.transfer(5, token, chain.address(6), 500n * ETHER);
    await chain.client.mine({ blocks: 400 });
    await chain.wait(PERIOD - 60n);
    await azara.mint(token, chain.address(8), 1_000_000n * ETHER);
    await chain.wait(120);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "proposed", pool: ETHER }]);
    const rows = await db.select().from(payouts);
    const amountOf = (index: number) => rows.find(({ account }) => account === chain.address(index))?.amount ?? 0n;
    expect(amountOf(4)).toBe(0n);
    expect(amountOf(5)).toBeGreaterThan(0n);
    expect(amountOf(6)).toBeGreaterThan(0n);
    // One of about 400 blocks, with a thousand times the balance of everybody else.
    const [sellerWeight, lateWeight] = [5, 8].map((i) => rows.find(({ account }) => account === chain.address(i))?.weight ?? 0n);
    expect(lateWeight).toBeLessThan((sellerWeight ?? 0n) * 1_000_000n);
  });

  it("covers two periods after one with too little to pay", async () => {
    const azara = await deployAzara(chain);
    const { db, round, jobs, epochs } = await start(azara);
    const startAt = await chain.now();
    const { address } = await open(azara, db, fixed({ minPool: String(ETHER) }), { fund: ETHER / 2n, startAt });
    await chain.wait(PERIOD);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "rolled_over", periodEnd: startAt + PERIOD }]);
    await chain.send(7, address, "0x", ETHER);
    await round();
    expect(await epochs(address)).toEqual([]);
    await chain.wait(PERIOD);
    await round();
    expect(await epochs(address)).toMatchObject([{ periodStart: startAt, periodEnd: startAt + 2n * PERIOD, pool: (3n * ETHER) / 2n }]);
  });

  it("covers only as many periods as fit into its ledger, and pays only their part", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, jobs, alerts } = await start(azara, { maxTransfers: 4 });
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    await chain.wait(5);
    const startAt = await chain.now();
    const { address } = await open(azara, db, holders(token), { startAt, claimWindow: 100n * PERIOD });
    /** So many transfers in the period that has just begun. */
    const trade = async (count: number) => {
      for (let i = 0; i < count; i++) await azara.transfer(4, token, chain.address(5 + (i % 2)), 100n);
      await chain.wait(PERIOD);
    };
    await trade(2);
    await trade(2);
    await trade(3);
    await round();
    // Two of three periods, because the third one would make seven transfers.
    expect(await epochs(address)).toMatchObject([{ periodStart: startAt, periodEnd: startAt + 2n * PERIOD, pool: (2n * ETHER) / 3n }]);
    expect(await jobs(address)).toMatchObject([{ state: "built", periodEnd: startAt + 2n * PERIOD }]);
    await azara.attest(address, 1n, await readEpoch(address, 1n));
    await chain.wait(20);
    await round();
    const [first, second] = await epochs(address);
    expect(second).toMatchObject({ status: "proposed", periodStart: startAt + 2n * PERIOD, periodEnd: startAt + 3n * PERIOD, pool: ETHER - (first?.total ?? 0n) });
    expect(alerts).toEqual([]);
  });

  it("waits when one period alone has too much for a ledger, until an operator raises the limit", async () => {
    const azara = await deployAzara(chain);
    const first = await start(azara, { maxTransfers: 2, maxRecipients: 1 });
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    await chain.wait(5);
    const { address } = await open(azara, first.db, holders(token));
    for (const holder of [5, 6, 7]) await azara.transfer(4, token, chain.address(holder), 100n);
    await chain.wait(PERIOD);
    await first.round();
    expect(await first.jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "CAPACITY_EXCEEDED", lastError: expect.stringContaining("one period has more than 2 transfers") as string }]);
    const second = await start(azara, { db: first.db, maxTransfers: 3, maxRecipients: 3 });
    await hurry(first.db);
    await second.round();
    expect(await second.jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "CAPACITY_EXCEEDED", lastError: "4 accounts would be paid, the limit is 3" }]);
    const third = await start(azara, { db: first.db, maxTransfers: 3, maxRecipients: 4 });
    await hurry(first.db);
    await third.round();
    expect(await third.epochs(address)).toMatchObject([{ status: "proposed", recipients: 4n }]);
    expect([first, second, third].map(({ alerts }) => alerts)).toEqual([["EPOCH_HELD"], ["EPOCH_HELD"], []]);
  });

  it("says so when the part of the funds would pay nobody", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, jobs, alerts } = await start(azara, { maxTransfers: 2 });
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    await chain.wait(5);
    const { address } = await open(azara, db, holders(token, { minAmount: String((6n * ETHER) / 10n) }));
    for (let i = 0; i < 2; i++) {
      for (const holder of [5, 6]) await azara.transfer(4, token, chain.address(holder), 1n);
      await chain.wait(PERIOD);
    }
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "CAPACITY_EXCEEDED", lastError: expect.stringContaining("only 1 of 2 periods") as string }]);
    expect(alerts).toEqual(["EPOCH_HELD"]);
    await chain.send(7, address, "0x", ETHER);
    await hurry(db);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "proposed", pool: ETHER, recipients: 1n }]);
  });

  it("pays at most the limit, and the rest later", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs } = await start(azara);
    const { address } = await open(azara, db, fixed(), { fund: 3n * ETHER, claimWindow: 10n * PERIOD });
    await chain.wait(PERIOD);
    await round();
    const [first] = await epochs(address);
    expect(first).toMatchObject({ pool: 2n * ETHER });
    await azara.attest(address, 1n, await readEpoch(address, 1n));
    await chain.wait(PERIOD);
    await round();
    expect((await epochs(address))[1]).toMatchObject({ id: 2, pool: 3n * ETHER - (first?.total ?? 0n) });
  });

  it("is not made for other operators, or for assets that Azara does not support", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, alerts } = await start(azara);
    const strange = await azara.deployToken("StagingUSD");
    const inStrange = await open(azara, db, fixed({ asset: strange }), { asset: strange, fund: 0n });
    await azara.mint(strange, inStrange.address, ETHER);
    const custom = await open(azara, db, fixed());
    await azara.call(ISSUER, custom.address, distributorAbi, "scheduleRoles", [chain.address(5), chain.address(6)]);
    await chain.wait(150);
    await azara.call(ISSUER, custom.address, distributorAbi, "applyRoles");
    await chain.wait(PERIOD);
    await round();
    expect(await epochs(inStrange.address)).toEqual([]);
    expect(await epochs(custom.address)).toEqual([]);
    expect(alerts).toEqual([]);
  });
});

describe("a distributor whose policy nobody knows", () => {
  it("is worth an alarm only when there is money in it", async () => {
    const azara = await deployAzara(chain);
    const { round, jobs, alerts } = await start(azara);
    const { address } = await azara.createDistributor({ policyHash: `0x${"77".repeat(32)}`, startAt: await chain.now() });
    await chain.wait(PERIOD);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "POLICY_UNKNOWN" }]);
    expect(alerts).toEqual([]);
    await chain.send(7, address, "0x", 1n);
    await round();
    expect(alerts).toEqual(["EPOCH_HELD"]);
  });
});

describe("a cancelled epoch", () => {
  it("waits for the issuer when they cancelled it", async () => {
    const azara = await deployAzara(chain);
    const { db, round, jobs, epochs, alerts } = await start(azara);
    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    await round();
    await azara.attest(address, 1n, await readEpoch(address, 1n));
    await azara.call(ISSUER, address, distributorAbi, "cancel", [1n]);
    await round();
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", epochId: 1, lastErrorCode: "CANCELLED_BY_ISSUER" }]);
    expect(await epochs(address)).toHaveLength(1);
    expect(alerts).toEqual([]);

    // What the API does with a signed request to propose again.
    await db.update(epochJobs).set({ state: "building", lastErrorCode: null, lastError: null, nextRunAt: sql`now()` });
    await round();
    const [first, second] = await epochs(address);
    expect(second).toMatchObject({ id: 2, status: "proposed", periodStart: first?.periodStart, periodEnd: first?.periodEnd });
  });

  it("leaves one copy behind, however often its issuer cancels and asks again", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, alerts } = await start(azara);
    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    await round();
    for (const id of [1n, 2n, 3n]) {
      await azara.call(ISSUER, address, distributorAbi, "cancel", [id]);
      await round();
      // The cancelled epoch can be recomputed until there is another one.
      expect((await db.select().from(ledgers)).map(({ dataHash }) => dataHash)).toEqual([(await epochs(address)).at(-1)?.dataHash]);
      await db.update(epochJobs).set({ state: "building", lastErrorCode: null, lastError: null, nextRunAt: sql`now()` });
      await round();
      await round();
    }
    const all = await epochs(address);
    expect(all.map(({ status }) => status)).toEqual(["cancelled", "cancelled", "cancelled", "proposed"]);
    expect((await db.select().from(ledgers)).map(({ dataHash }) => dataHash)).toEqual([all[3]?.dataHash]);
    expect(new Set((await db.select().from(payouts)).map(({ epochId }) => epochId))).toEqual(new Set([4]));
    expect(alerts).toEqual([]);
  });

  it("is computed from fresh data after the attester's first rejection, and held after the second", async () => {
    const azara = await deployAzara(chain);
    const { db, round, jobs, epochs, alerts, store, publish, index } = await start(azara);
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    const { address } = await open(azara, db, holders(token));
    await chain.wait(PERIOD);
    await round();
    await azara.call(ATTESTER, address, distributorAbi, "cancel", [1n]);
    await index();
    await publish();
    expect(await store.nextBlock(token)).toBeNull();
    expect(await jobs(address)).toMatchObject([{ state: "building", epochId: 1 }]);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "cancelled", cancelledAs: "attester" }, { status: "proposed" }]);
    await azara.call(ATTESTER, address, distributorAbi, "cancel", [2n]);
    await round();
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", epochId: 2, lastErrorCode: "ATTESTER_REJECTED" }]);
    expect(await epochs(address)).toHaveLength(2);
    expect(new Set(alerts)).toEqual(new Set(["EPOCH_HELD"]));
  });

  it("is proposed again when the attester never answered, after an alarm", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, alerts } = await start(azara);
    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    await round();
    await chain.wait(40);
    await round();
    expect(alerts).toEqual([]);
    await chain.wait(30); // more than half of the 120 seconds that the attester has
    await round();
    expect(new Set(alerts)).toEqual(new Set(["NO_VERDICT"]));
    await chain.wait(55);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "cancelled", cancelledAs: "publisher" }]);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "cancelled" }, { status: "proposed" }]);
  });
});

describe("a crash", () => {
  /** The chain through an RPC that fails in one way. */
  const broken = (change: Partial<PublicClient>): PublicClient => ({ ...chain.reader, ...change });

  it("before the transaction went out leads to one proposal", async () => {
    const azara = await deployAzara(chain);
    const first = await start(azara, { client: broken({ call: () => Promise.reject(new Error("the connection broke")) }) });
    const { address } = await open(azara, first.db, fixed());
    await chain.wait(PERIOD);
    await first.index();
    const before = await transactionsOf(PUBLISHER);
    await first.publish().catch(() => undefined);
    expect(await first.jobs(address)).toMatchObject([{ state: "built", epochId: 1 }]);
    const second = await start(azara, { db: first.db });
    await second.round();
    await second.round();
    expect(await second.epochs(address)).toHaveLength(1);
    expect(await transactionsOf(PUBLISHER)).toBe(before + 1);
  });

  it("right after the transaction went out sends nothing twice", async () => {
    const azara = await deployAzara(chain);
    const first = await start(azara, { client: broken({ getTransactionReceipt: () => Promise.reject(new Error("the process died")) }) });
    const { address } = await open(azara, first.db, fixed());
    await chain.wait(PERIOD);
    await first.index();
    const before = await transactionsOf(PUBLISHER);
    await first.publish().catch(() => undefined);
    expect(await first.db.select().from(outboxTxs)).toMatchObject([{ status: "sent" }]);
    const second = await start(azara, { db: first.db });
    await second.round();
    await second.round();
    expect(await second.jobs(address)).toMatchObject([{ state: "proposed", epochId: 1 }]);
    expect(await second.epochs(address)).toHaveLength(1);
    expect(await transactionsOf(PUBLISHER)).toBe(before + 1);
  });

  it("leaves nothing of a proposal that the contract refused", async () => {
    const azara = await deployAzara(chain);
    const first = await start(azara, { client: broken({ call: () => Promise.reject(new Error("the connection broke")) }) });
    const { address } = await open(azara, first.db, fixed());
    await chain.wait(PERIOD);
    await first.index();
    await first.publish().catch(() => undefined);
    expect(await first.db.select().from(payouts)).toHaveLength(5);

    // The issuer changes operators at that very moment, and later changes back.
    const change = async (publisher: Address, attester: Address) => {
      await azara.call(ISSUER, address, distributorAbi, "scheduleRoles", [publisher, attester]);
      await chain.wait(125);
      await azara.call(ISSUER, address, distributorAbi, "applyRoles");
    };
    await change(chain.address(5), chain.address(6));
    const second = await start(azara, { db: first.db });
    await second.round();
    expect(await second.db.select().from(outboxTxs)).toMatchObject([{ status: "failed", error: "NotPublisher" }]);
    await change(chain.address(PUBLISHER), chain.address(ATTESTER));
    await second.round();
    expect(await second.jobs(address)).toMatchObject([{ state: "building", attempt: 1, lastError: "NotPublisher" }]);
    expect(await second.db.select().from(payouts)).toEqual([]);
    expect(await second.db.select().from(ledgers)).toEqual([]);
    await hurry(second.db);
    await second.round();
    expect(await second.epochs(address)).toMatchObject([{ id: 1, status: "proposed" }]);
    expect(await second.db.select().from(payouts)).toHaveLength(5);
  });
});

describe("an indexer that has stopped", () => {
  it("is noticed after five minutes", async () => {
    const azara = await deployAzara(chain);
    const { index, publish, alerts } = await start(azara);
    await index();
    await chain.wait(290);
    await publish();
    expect(alerts).toEqual([]);
    await chain.wait(20);
    await publish();
    expect(alerts).toEqual(["INDEXER_LAG"]);
    await index();
    await publish();
    expect(alerts).toEqual(["INDEXER_LAG"]);
  });
});

describe("the database", () => {
  it("is filled again from the chain after a total loss, without an alarm", async () => {
    const azara = await deployAzara(chain);
    const before = await start(azara);
    const token = await azara.deployToken("StagingToken");
    for (const holder of [4, 5, 6]) await azara.mint(token, chain.address(holder), BigInt(holder) * ETHER);
    const policy = holders(token);
    const { address } = await open(azara, before.db, policy);
    await chain.wait(PERIOD);
    await before.round();
    await azara.call(ISSUER, address, distributorAbi, "cancel", [1n]);
    await before.round();
    await before.db.update(epochJobs).set({ state: "building", lastErrorCode: null, lastError: null });
    await before.round();
    await azara.attest(address, 2n, await readEpoch(address, 2n));
    await azara.transfer(4, token, chain.address(9), ETHER);
    await chain.send(7, address, "0x", ETHER);
    await chain.wait(PERIOD);
    await before.round();
    expect(await before.epochs(address)).toMatchObject([{ status: "cancelled" }, { status: "closed" }, { status: "proposed" }]);

    const after = await start(azara);
    await savePolicy(after.db, policy);
    await after.round();
    await after.round();
    const contents = async (db: Db) => ({
      ledgers: await db.select({ dataHash: ledgers.dataHash, body: ledgers.bodyGzip, tree: ledgers.tree }).from(ledgers).orderBy(asc(ledgers.dataHash)),
      payouts: await db.select().from(payouts).orderBy(asc(payouts.epochId), asc(payouts.account)),
      epochs: await db.select().from(epochs).orderBy(asc(epochs.id)),
    });
    expect(await contents(after.db)).toEqual(await contents(before.db));
    expect(await after.jobs(address)).toMatchObject([{ state: "done", epochId: 2 }, { state: "proposed", epochId: 3 }]);
    expect(after.alerts).toEqual([]);
  });

  it("knows a proposal that somebody else made with our key", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, alerts } = await start(azara);
    const startAt = await chain.now();
    const { address } = await open(azara, db, fixed(), { startAt });
    await chain.wait(PERIOD);
    await azara.propose(address, {
      epochId: 1n, policyHash: hashPolicy(fixed()), periodStart: startAt, periodEnd: startAt + PERIOD, pool: ETHER,
      shares: [{ account: chain.address(11), share: 1n }],
    });
    await round();
    expect(alerts).toEqual(["UNEXPECTED_PROPOSAL"]);
    expect(await epochs(address)).toMatchObject([{ status: "cancelled", cancelledAs: "publisher" }]);
    await round();
    expect(await epochs(address)).toMatchObject([{}, { status: "proposed", recipients: 5n }]);
    expect(alerts).toHaveLength(1);
  });

  it("knows it as well when it names blocks that don't exist, so that nobody waits for them", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, alerts } = await start(azara);
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    const startAt = await chain.now();
    const { address } = await open(azara, db, holders(token), { startAt });
    await chain.wait(PERIOD);
    const far = 2n ** 64n - 1n;
    await azara.call(PUBLISHER, address, distributorAbi, "propose", [{
      epochId: 1n, root: `0x${"ab".repeat(32)}`, dataHash: `0x${"cd".repeat(32)}`, total: ETHER, pool: ETHER, periodStart: startAt,
      periodEnd: startAt + PERIOD, startBlock: 1n, endBlock: far, recipients: 1, dataURI: "",
    }]);
    await round();
    expect(alerts).toEqual(["UNEXPECTED_PROPOSAL"]);
    expect(await epochs(address)).toMatchObject([{ status: "cancelled", cancelledAs: "publisher", endBlock: far }]);
  });

  it("has a token read again once when a ledger is lost, and says so when that doesn't help", async () => {
    const azara = await deployAzara(chain);
    const { db, round, index, store, context, alerts } = await start(azara);
    const token = await azara.deployToken("StagingToken");
    for (const holder of [4, 5]) await azara.mint(token, chain.address(holder), 1_000n);
    await open(azara, db, holders(token));
    await chain.wait(PERIOD);
    await round();
    const stored = () => db.select().from(payouts).orderBy(asc(payouts.account));
    const before = await stored();
    expect(before).toHaveLength(2);

    const strangers: Strangers = { later: new Map(), readAgain: new Set() };
    /** Loses the ledger, together with the transfers that it was computed from. */
    const lose = async () => {
      await db.delete(payouts);
      await db.delete(ledgers);
      await store.sumUp(token, (await store.nextBlock(token)) ?? 0n);
    };
    const look = async () => {
      strangers.later.clear();
      await checkProposals(context, strangers, await blockTime(chain.reader, "latest"), signal);
    };
    await lose();
    await look();
    expect(await store.nextBlock(token)).toBeNull();
    await index();
    await look();
    expect(await stored()).toEqual(before);
    expect(alerts).toEqual([]);

    await lose();
    await look();
    expect(await store.nextBlock(token)).not.toBeNull();
    expect(alerts).toEqual(["RECOMPUTE_MISMATCH"]);
  });
});

describe("upkeep", () => {
  it("empties splitters that hold enough, and closes epochs whose time is over", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs } = await start(azara);
    const { address, splitter } = await open(azara, db, fixed(), {
      fund: 0n, claimWindow: 60n, splitter: { beneficiary: chain.address(8), shareBps: 3_000 },
    });
    if (splitter === null) throw new Error("no splitter");
    await chain.send(7, splitter, "0x", 1_000n);
    await round();
    const pending = () => chain.client.readContract({ abi: splitterAbi, address: splitter, functionName: "pending" });
    expect(await pending()).toBe(1_000n); // not worth the gas

    await chain.send(7, splitter, "0x", ETHER);
    await chain.wait(PERIOD);
    await round();
    expect(await pending()).toBe(0n);
    // The epoch already pays out what the splitter held.
    expect(await epochs(address)).toMatchObject([{ pool: ((ETHER + 1_000n) * 3n) / 10n }]);
    await azara.attest(address, 1n, await readEpoch(address, 1n));
    await chain.wait(100);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "closed" }]);
  });
});

describe("a proposal that waited", () => {
  it("goes out only while it still pays out what is there", async () => {
    const azara = await deployAzara(chain);
    const { db, context } = await start(azara);
    const { address } = await open(azara, db, fixed());
    const hash: Hex = `0x${"ab".repeat(32)}`;
    const proposal = (pool: bigint) => ({
      purpose: `propose:${address}:1:${hash}`,
      to: address,
      data: encodeFunctionData({
        abi: distributorAbi, functionName: "propose",
        args: [{
          epochId: 1n, root: hash, dataHash: hash, total: 1n, pool, periodStart: 0n, periodEnd: 1n, startBlock: 1n, endBlock: 2n,
          recipients: 1, dataURI: "",
        }],
      }),
      createdAt: new Date(Date.now() - 6 * 60_000),
    });
    const tooLate = "more funds have arrived while it waited";
    expect(await refuseLate(context, proposal(ETHER))).toBeNull();
    await chain.send(7, address, "0x", ETHER / 100n);
    expect(await refuseLate(context, proposal(ETHER))).toBe(tooLate);
    expect(await refuseLate(context, { ...proposal(ETHER), createdAt: new Date() })).toBeNull();
    expect(await refuseLate(context, { ...proposal(ETHER), purpose: `cancel:${address}:1` })).toBeNull();
    // One epoch pays out two ether at most, so what arrives above that changes nothing.
    await chain.send(7, address, "0x", 5n * ETHER);
    expect(await refuseLate(context, proposal(ETHER))).toBe(tooLate);
    expect(await refuseLate(context, proposal(2n * ETHER))).toBeNull();
  });
});

describe("a database that is almost full", () => {
  it("raises an alarm, and has no room for large epochs", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, alerts } = await start(azara, { gigabytes: 0.001 });
    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "proposed" }]);
    expect(new Set(alerts)).toEqual(new Set(["LOW_SPACE"]));
    await createSpace(db, 0.001).require(1_000);
    await expect(createSpace(db, 0.001).require(1_001)).rejects.toMatchObject({ code: "CAPACITY_EXCEEDED" });
    await createSpace(db, 100).require(100_000);
  });
});

describe("a token", () => {
  it("that changes balances without an event is held, not paid", async () => {
    const azara = await deployAzara(chain);
    const { db, round, jobs, epochs, alerts } = await start(azara);
    const token = await azara.deployToken("SilentToken");
    await azara.mint(token, chain.address(4), 1_000n);
    const { address } = await open(azara, db, holders(token));
    await azara.call(DEPLOYER, token, parseAbi(["function shave(address account, uint256 amount)"]), "shave", [chain.address(4), 500n]);
    await chain.wait(PERIOD);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "building", lastErrorCode: "RECONCILIATION_FAILED" }]);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "RECONCILIATION_FAILED" }]);
    await hurry(db);
    await round();
    expect(await epochs(address)).toEqual([]);
    expect(await db.select().from(tokens).where(and(eq(tokens.address, token), eq(tokens.status, "unreliable")))).toHaveLength(1);
    expect(new Set(alerts)).toEqual(new Set(["EPOCH_HELD"]));
  });

  it("whose older transfers are summed up stops only the distributor that needs them", async () => {
    const azara = await deployAzara(chain);
    const { db, round, index, store, jobs, epochs, alerts } = await start(azara);
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    const early = await open(azara, db, holders(token));
    await chain.wait(PERIOD / 2n);
    const startAt = await chain.now();
    const late = await open(azara, db, holders(token), { startAt });
    await index();
    await store.sumUp(token, await firstBlockAtOrAfter(chain.reader, startAt));
    // What an earlier failure has left behind must not outlast the next success.
    await db.update(tokens).set({ status: "unreliable" });
    await chain.wait(PERIOD);
    await round();
    expect(await jobs(early.address)).toMatchObject([{ state: "held", lastErrorCode: "CAPACITY_EXCEEDED" }]);
    expect(await epochs(late.address)).toMatchObject([{ status: "proposed" }]);
    expect(await db.select({ status: tokens.status }).from(tokens)).toEqual([{ status: "ok" }]);
    expect(alerts).toEqual(["EPOCH_HELD"]);
  });

  it("that is too busy is held as well", async () => {
    const azara = await deployAzara(chain);
    const { db, round, jobs } = await start(azara);
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    const { address } = await open(azara, db, holders(token));
    await round();
    await db.update(tokens).set({ status: "over_capacity" });
    await chain.wait(PERIOD);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "CAPACITY_EXCEEDED" }]);
  });
});
