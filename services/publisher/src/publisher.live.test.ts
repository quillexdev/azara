import { gunzipSync } from "node:zlib";
import { safeBlock } from "@azara/chain/blocks";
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
import type { Address, FixedPolicy, HoldersPolicy, Policy } from "@azara/protocol";
import { distributorAbi, splitterAbi } from "@azara/protocol/abi";
import { createLogger } from "@azara/shared";
import { and, asc, eq, sql } from "drizzle-orm";
import { parseAbi } from "viem";
import type { PublicClient } from "viem";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { syncContracts } from "../../indexer/src/contracts.ts";
import { registerFactory } from "../../indexer/src/factory.ts";
import { syncTokens } from "../../indexer/src/token.ts";
import { createRound } from "./round.ts";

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
    explorerUrl: null, explorerApiUrl: null, requestsPerSecond: 1_000,
    assets: [ZERO_ADDRESS, ...assets].map((address) => ({ address, symbol: "X", name: "X", decimals: 18, maxPool: 2n * ETHER })),
  };
}

/** A database with the indexer and the publisher at work, as after a fresh start. */
async function start(azara: Azara, options: { db?: Db; client?: PublicClient; assets?: Address[]; slotSeconds?: bigint } = {}) {
  const client = options.client ?? chain.reader;
  let { db } = options;
  if (db === undefined) {
    const database = await createTestDatabase(inject("postgresPort"));
    opened.push(database);
    ({ db } = database.app);
    await registerFactory({ db, client: chain.reader, explorer: null }, 46_630, azara.factory);
  }
  const config = configFor(azara.factory, options.assets);
  const alerts: string[] = [];
  const store = createTransferStore(db);
  const outbox = new Outbox({ store: createOutboxStore(db), client, account: chain.account(PUBLISHER), maxFee: ETHER, receiptWaitMs: 500 });
  const publish = createRound({
    db, client, config, outbox, log, windows: new Map(), publicApiUrl: "https://api.example",
    alert: (code) => alerts.push(code),
  }, { slotSeconds: options.slotSeconds ?? 1n });
  const index = async () => {
    await syncContracts({ db, client: chain.reader, config, signal });
    await syncTokens({ db, client: chain.reader, explorer: null, log, signal }, store, await safeBlock(chain.reader, config.safeMode));
  };
  return {
    db, alerts, store, index, outbox,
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

  it("is proposed again when the attester never answered", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs } = await start(azara);
    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    await round();
    await chain.wait(125);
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
