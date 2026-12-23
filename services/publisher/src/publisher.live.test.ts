import { gunzipSync } from "node:zlib";
import { BlockFinder, blockTime, firstBlockAtOrAfter } from "@azara/chain/blocks";
import type { ChainConfig } from "@azara/chain/config";
import { readDistributor } from "@azara/chain/distributor";
import { ATTESTER, DEPLOYER, deployAzara, ISSUER, PUBLISHER } from "@azara/chain/testing/azara";
import type { Azara, NewDistributor } from "@azara/chain/testing/azara";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { Outbox } from "@azara/chain/tx";
import { createOutboxStore, createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { distributors, epochJobs, epochs, factories, ledgers, outboxTxs, payouts, policies, reviews, tokens } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { canonicalizePolicy, computeEpoch, hashPolicy, proofAt, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, FixedPolicy, Hex, HoldersPolicy, Policy } from "@azara/protocol";
import { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import { createLogger } from "@azara/shared";
import { and, asc, eq, like, sql } from "drizzle-orm";
import { createPublicClient, custom, encodeFunctionData, parseAbi } from "viem";
import type { PublicClient } from "viem";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { review } from "../../attester/src/review.ts";
import { registerFactory } from "../../indexer/src/factory.ts";
import { createTestIndexer } from "../../indexer/src/testing/index.ts";
import { releaseHold } from "../../ops/src/holds.ts";
import { createRound } from "./round.ts";
import { createSpace } from "./space.ts";
import { refuse } from "./submit.ts";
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
    appEnv: "rehearsal", chainId: 46_630, factory, olderFactories: [], allowedPeriods: [PERIOD], safeMode: { kind: "age", seconds: 0n },
    explorerUrl: null, explorerApiUrl: null, requestsPerSecond: 1_000, maxTransfers: 500_000, maxRecipients: 100_000,
    assets: [ZERO_ADDRESS, ...assets].map((address) => ({ address, symbol: "X", name: "X", decimals: 18, maxPool: 2n * ETHER })),
  };
}

type Options = {
  database?: TestDatabase; client?: PublicClient; assets?: Address[]; slotSeconds?: bigint; gigabytes?: number; maxTransfers?: number; maxRecipients?: number;
  /** With one wei, every transaction waits for a lower fee. */
  maxFee?: bigint;
};
type Services = Awaited<ReturnType<typeof start>>;

/** A database with the indexer and the publisher at work, as after a fresh start. */
async function start(azara: Azara, options: Options = {}) {
  const client = options.client ?? chain.reader;
  const database = options.database ?? (await createTestDatabase(inject("postgresPort")));
  const { db } = database.app;
  if (options.database === undefined) {
    opened.push(database);
    await registerFactory({ db, client: chain.reader, explorer: null }, 46_630, azara.factory);
  }
  const { maxTransfers = 500_000, maxRecipients = 100_000 } = options;
  const config = { ...configFor(azara.factory, options.assets), maxTransfers, maxRecipients };
  const alerts: string[] = [];
  const messages: string[] = [];
  const store = createTransferStore(db);
  const outbox = new Outbox({
    store: createOutboxStore(db), client, account: chain.account(PUBLISHER), maxFee: options.maxFee ?? ETHER, receiptWaitMs: 500,
    refuse: (tx) => refuse(context, tx),
  });
  const context: Publisher = {
    db, client, config, outbox, log, finder: new BlockFinder(client), publicApiUrl: "https://api.example", space: createSpace(db, options.gigabytes ?? 100),
    alert: (code, message) => {
      alerts.push(code);
      messages.push(message);
    },
  };
  const publish = createRound(context, { slotSeconds: options.slotSeconds ?? 1n });
  const index = createTestIndexer({ db, client: chain.reader, config, log });
  return {
    database, db, alerts, messages, store, index, outbox, context,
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

/** Cancels the newest epoch as the attester. Its review names the checks that failed, unless nobody knows that attester. */
async function reject(azara: Azara, { database, epochs: list }: Services, distributor: Address, failed: string[] | null): Promise<void> {
  const epoch = (await list(distributor)).at(-1);
  if (epoch === undefined) throw new Error("there is no epoch");
  if (failed !== null) {
    await database.attester.db.insert(reviews).values({
      distributor, epochId: epoch.id, dataHash: epoch.dataHash, proposal: "0x01", attempt: 2, verdict: "cancelled", engineSha256: "0".repeat(64),
      checks: failed.map((id) => ({ id, passed: false, detail: "it differs" })),
    });
  }
  await azara.call(ATTESTER, distributor, distributorAbi, "cancel", [BigInt(epoch.id)]);
}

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

  it("does not wait for the minimum when the issuer has lowered it", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs } = await start(azara);
    const startAt = await chain.now();
    const [old, lower] = [fixed({ minPool: String(ETHER) }), fixed({ minPool: String(ETHER / 10n) })];
    const { address } = await open(azara, db, old, { fund: ETHER / 2n, startAt });
    await savePolicy(db, lower);
    await azara.call(ISSUER, address, distributorAbi, "schedulePolicy", [hashPolicy(lower)]);
    await chain.wait(PERIOD);
    await round();
    expect(await epochs(address)).toMatchObject([{ policyHash: hashPolicy(old), periodEnd: startAt + PERIOD, pool: ETHER / 2n }]);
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
    const second = await start(azara, { database: first.database, maxTransfers: 3, maxRecipients: 3 });
    await hurry(first.db);
    await second.round();
    expect(await second.jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "CAPACITY_EXCEEDED", lastError: "4 accounts would be paid, the limit is 3" }]);
    const third = await start(azara, { database: first.database, maxTransfers: 3, maxRecipients: 4 });
    await hurry(first.db);
    await third.round();
    expect(await third.epochs(address)).toMatchObject([{ status: "proposed", recipients: 4n }]);
    expect([first, second, third].map(({ alerts }) => alerts)).toEqual([["EPOCH_HELD"], ["EPOCH_HELD"], []]);
  });

  it("is computed again at once when an operator releases it while an attempt still runs", async () => {
    const azara = await deployAzara(chain);
    const { db, context, round, epochs, jobs, alerts } = await start(azara, { maxRecipients: 4 });
    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", attempt: 1, lastErrorCode: "CAPACITY_EXCEEDED" }]);
    await hurry(db);
    const search = context.finder.firstAtOrAfter.bind(context.finder);
    vi.spyOn(context.finder, "firstAtOrAfter").mockImplementationOnce(async (time) => {
      await releaseHold(db, address);
      return await search(time);
    });
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "building", attempt: 0, lastErrorCode: null }]);
    expect(alerts).toEqual(["EPOCH_HELD"]); // from the first attempt
    context.config.maxRecipients = 5;
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "proposed", recipients: 5n }]);
  });

  it("says so when the part of the funds would pay nobody", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, jobs, alerts } = await start(azara, { maxTransfers: 2 });
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    await chain.wait(5);
    const { address } = await open(azara, db, holders(token, { minAmount: String((6n * ETHER) / 10n) }));
    const everybody = [4, 5, 6].map((i) => chain.address(i)).sort();
    const forNobody = await open(azara, db, holders(token, { exclude: everybody }), { fund: ETHER / 1_000n });
    for (let i = 0; i < 2; i++) {
      for (const holder of [5, 6]) await azara.transfer(4, token, chain.address(holder), 1n);
      await chain.wait(PERIOD);
    }
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "CAPACITY_EXCEEDED", lastError: expect.stringContaining("only 1 of 2 periods") as string }]);
    expect(await jobs(forNobody.address)).toMatchObject([{ state: "held", lastError: expect.stringMatching(/^only 1 of 2 periods .* nobody held the token, or only excluded accounts did$/) as string }]);
    expect(alerts).toEqual(["EPOCH_HELD"]);
    await chain.send(7, address, "0x", ETHER);
    await hurry(db);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "proposed", pool: ETHER, recipients: 1n }]);
  });

  it("does not wait for the minimum when that would only make it too large", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, jobs, alerts } = await start(azara, { maxTransfers: 4 });
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    await chain.wait(5);
    const startAt = await chain.now();
    const poor = { minPool: String(2n * ETHER) };
    const { address } = await open(azara, db, holders(token, poor), { startAt });
    const forNobody = await open(azara, db, holders(token, { ...poor, minAmount: String(ETHER) }), { startAt });
    const trade = async (count: number) => {
      for (let i = 0; i < count; i++) await azara.transfer(4, token, chain.address(5 + (i % 2)), 100n);
      await chain.wait(PERIOD);
    };
    // While everything fits, more periods can only add to what there is to pay.
    for (const [count, periods] of [[3, 1n], [1, 2n]] as const) {
      await trade(count);
      await round();
      expect(await jobs(address)).toMatchObject([{ state: "rolled_over", periodEnd: startAt + periods * PERIOD }]);
    }
    await trade(3);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "proposed", periodStart: startAt, periodEnd: startAt + 2n * PERIOD, pool: (2n * ETHER) / 3n }]);
    // More funds may still help, so nobody has to look.
    expect(await jobs(forNobody.address)).toMatchObject([{ state: "rolled_over", periodEnd: startAt + 3n * PERIOD, lastErrorCode: "NO_RECIPIENTS" }]);
    expect(alerts).toEqual([]);
  });

  it("raises an alarm when nobody would be paid even from the largest pool", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, jobs, alerts } = await start(azara);
    const rules = fixed({ minAmount: String(2n * ETHER) });
    const { address } = await open(azara, db, rules, { fund: 2n * ETHER - 1n });
    await chain.wait(PERIOD);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "rolled_over", lastErrorCode: "NO_RECIPIENTS" }]);
    expect(alerts).toEqual([]);
    await chain.send(ISSUER, address, "0x", 1n);
    await chain.wait(PERIOD);
    await round();
    expect(await epochs(address)).toEqual([]);
    expect(alerts).toEqual(["EPOCH_HELD"]);
  });

  it("says whether nobody has a claim to it, or whether the minimum is too high for everybody", async () => {
    const azara = await deployAzara(chain);
    const { db, round, messages } = await start(azara);
    const [token, unused] = [await azara.deployToken("StagingToken"), await azara.deployToken("StagingToken")];
    await azara.mint(token, chain.address(4), 1_000n);
    const fund = 2n * ETHER;
    const [nobody, tooHigh] = ["nobody held the token, or only excluded accounts did", "nobody reaches the minimum payout"];
    const reasons = new Map([
      [(await open(azara, db, holders(unused), { fund })).address, nobody],
      [(await open(azara, db, holders(token, { exclude: [chain.address(4)] }), { fund })).address, nobody],
      [(await open(azara, db, holders(token, { minAmount: String(3n * ETHER) }), { fund })).address, tooHigh],
    ]);
    await chain.wait(PERIOD);
    await round();
    expect(new Set(messages)).toEqual(new Set([...reasons].map(([address, reason]) => `the next epoch of ${address} waits: ${reason}, and more funds would not change that`)));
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

  it("pays by the old rules only up to the limit, and what is above it by the new ones", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs } = await start(azara);
    const startAt = await chain.now();
    const [old, later] = [fixed(), fixed({ shares: [{ account: chain.address(8), share: "1" }] })];
    const { address } = await open(azara, db, old, { startAt, claimWindow: 10n * PERIOD });
    await savePolicy(db, later);
    await azara.call(ISSUER, address, distributorAbi, "schedulePolicy", [hashPolicy(later)]);
    await chain.wait(PERIOD);
    // The announced date is over, but not the last epoch of the old rules.
    await chain.send(7, address, "0x", 2n * ETHER);
    await round();
    const [last] = await epochs(address);
    expect(last).toMatchObject({ policyHash: hashPolicy(old), periodStart: startAt, periodEnd: startAt + PERIOD, pool: 2n * ETHER });
    await azara.attest(address, 1n, await readEpoch(address, 1n));
    await chain.wait(PERIOD);
    await round();
    const rest = 3n * ETHER - (last?.total ?? 0n);
    expect((await epochs(address))[1]).toMatchObject({ policyHash: hashPolicy(later), periodStart: startAt + PERIOD, pool: rest });
    const paid = db.select({ account: payouts.account, amount: payouts.amount }).from(payouts).where(eq(payouts.epochId, 2));
    expect(await paid).toEqual([{ account: chain.address(8), amount: rest }]);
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
    // Anybody can send next to nothing, so it takes a thousandth of the limit per epoch.
    await chain.send(7, address, "0x", ETHER / 500n - 1n);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "POLICY_UNKNOWN" }]);
    expect(alerts).toEqual([]);
    await chain.send(7, address, "0x", 1n);
    await round();
    expect(alerts).toEqual(["EPOCH_HELD"]);
  });

  it("is no longer held once somebody has uploaded the file, also while its period still runs", async () => {
    const azara = await deployAzara(chain);
    const { db, round, jobs, epochs } = await start(azara);
    const { address } = await azara.createDistributor({ policyHash: hashPolicy(fixed()), startAt: await chain.now() });
    await chain.send(7, address, "0x", ETHER);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "POLICY_UNKNOWN" }]);
    await savePolicy(db, fixed());
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "building", lastErrorCode: null, lastError: null }]);
    await chain.wait(PERIOD);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "proposed" }]);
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

  it("is proposed again also when its issuer asks for that while the publisher looks at it", async () => {
    const azara = await deployAzara(chain);
    const { db, round, publish, jobs, epochs } = await start(azara);
    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    await round();
    await azara.call(ISSUER, address, distributorAbi, "cancel", [1n]);
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "CANCELLED_BY_ISSUER" }]);
    // The publisher has read the job and waits for the rules, when the API stores what the issuer wants.
    const { looking } = await db.transaction(async (tx) => {
      await tx.execute(sql`lock table policies`);
      const looking = publish();
      await vi.waitFor(async () => {
        const { rows } = await tx.execute(sql`select from pg_locks where not granted and relation = 'policies'::regclass
          and database = (select oid from pg_database where datname = current_database())`);
        expect(rows).toHaveLength(1);
      }, { timeout: 30_000, interval: 20 });
      await db.update(epochJobs).set({ state: "building", lastErrorCode: null, lastError: null, nextRunAt: sql`now()` });
      return { looking };
    });
    await looking;
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "cancelled" }, { id: 2, status: "proposed" }]);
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

  it("is computed from fresh data when the attester found other transfers, and held after its second rejection", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { db, round, jobs, epochs, alerts, store, publish, index } = services;
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    const { address } = await open(azara, db, holders(token));
    await chain.wait(PERIOD);
    await round();
    await reject(azara, services, address, ["A6", "A10"]);
    await index();
    await publish();
    expect(await store.nextBlock(token)).toBeNull();
    expect(await jobs(address)).toMatchObject([{ state: "building", epochId: 1 }]);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "cancelled", cancelledAs: "attester" }, { status: "proposed" }]);
    await reject(azara, services, address, ["A6"]);
    await round();
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", epochId: 2, lastErrorCode: "ATTESTER_REJECTED" }]);
    expect(await epochs(address)).toHaveLength(2);
    expect(new Set(alerts)).toEqual(new Set(["EPOCH_HELD"]));
  });

  it.each([["another check failed", ["A9"]], ["nobody knows that attester", null]])("costs the token nothing when %s", async (_, failed) => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { db, round, epochs, store, publish, index } = services;
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    const { address } = await open(azara, db, holders(token));
    await chain.wait(PERIOD);
    await round();
    await reject(azara, services, address, failed);
    await index();
    await publish();
    expect(await store.nextBlock(token)).not.toBeNull();
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "cancelled" }, { status: "proposed" }]);
  });

  it("is proposed again as often as somebody forces money into the distributor, a little later each time", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { db, round, jobs, epochs, alerts } = services;
    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    await round();
    for (const pause of [0, 60_000, 120_000]) {
      await reject(azara, services, address, ["A8"]);
      const before = Date.now();
      await round();
      const [job] = await jobs(address);
      expect(job).toMatchObject({ state: "building" });
      const waits = (job?.nextRunAt.getTime() ?? 0) - before;
      expect(waits).toBeGreaterThanOrEqual(pause - 1_000);
      expect(waits).toBeLessThan(pause + 15_000);
      const { length } = await epochs(address);
      await hurry(db);
      await round();
      expect(await epochs(address)).toHaveLength(length + 1);
      expect((await epochs(address)).at(-1)).toMatchObject({ status: "proposed" });
    }
    expect(alerts).toEqual([]);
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

describe("an attester that gives no answer", () => {
  it("is worth an alarm only when it is Azara's, and when more than next to nothing waits for it", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, messages } = await start(azara);
    const ours = await open(azara, db, fixed());
    const poor = await open(azara, db, fixed(), { fund: ETHER / 1_000n }); // the limit is two ether
    const foreign = await open(azara, db, fixed());
    await azara.call(ISSUER, foreign.address, distributorAbi, "scheduleRoles", [chain.address(PUBLISHER), chain.address(6)]);
    await chain.wait(150);
    await azara.call(ISSUER, foreign.address, distributorAbi, "applyRoles");
    await chain.wait(PERIOD);
    await round();
    for (const { address } of [ours, poor, foreign]) expect(await epochs(address)).toMatchObject([{ status: "proposed" }]);
    await chain.wait(70);
    await round();
    expect(messages).toEqual([expect.stringContaining(ours.address)]);
    // An attester that a factory has named once stays Azara's, also after another factory has taken its place.
    const [factory] = await db.select().from(factories);
    if (factory === undefined) throw new Error("no factory is stored");
    await db.insert(factories).values({ ...factory, address: `0x${"0f".repeat(20)}`, attester: chain.address(6), retired: true });
    messages.length = 0;
    await round();
    expect(new Set(messages)).toEqual(new Set([ours, foreign].map(({ address }) => expect.stringContaining(address) as string)));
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
    const second = await start(azara, { database: first.database });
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
    const second = await start(azara, { database: first.database });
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
    const second = await start(azara, { database: first.database });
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

it("raises an alarm when a proposal fails again and again", async () => {
  const azara = await deployAzara(chain);
  const call = () => Promise.reject(new Error("the connection broke"));
  const { db, index, publish, jobs, alerts } = await start(azara, { client: { ...chain.reader, call } });
  const { address } = await open(azara, db, fixed());
  await chain.wait(PERIOD);
  await index();
  const failAgain = async (attempt: number) => {
    await publish().catch(() => undefined); // computes the epoch, but can't send its transaction
    await db.update(outboxTxs).set({ status: "failed", error: "NotPublisher" });
    await db.update(epochJobs).set({ attempt });
    await publish().catch(() => undefined);
    expect(await jobs(address)).toMatchObject([{ state: "building", attempt: attempt + 1, lastError: "NotPublisher" }]);
    await hurry(db);
  };
  await failAgain(6);
  expect(alerts).toEqual([]);
  await failAgain(7);
  expect(alerts).toEqual(["EPOCH_HELD"]);
});

it("says how often an epoch could not be proposed, whether its computations have failed or its proposals", async () => {
  const azara = await deployAzara(chain);
  const { db, context, round, messages } = await start(azara, { maxFee: 1n });
  const { address } = await open(azara, db, fixed());
  await chain.wait(PERIOD);
  await round();
  const textFor = (attempts: number, reason: string) =>
    `the next epoch of ${address} waits: it could not be proposed in ${attempts} attempts. The last reason: ${reason}`;
  // Seven computations have failed before that, and now one proposal.
  await db.update(epochJobs).set({ attempt: 7 });
  await db.update(outboxTxs).set({ status: "failed", error: "NotPublisher" });
  await round();
  expect(messages).toEqual([textFor(8, "NotPublisher")]);
  await hurry(db);
  vi.spyOn(context.finder, "firstAtOrAfter").mockRejectedValueOnce(new Error("the RPC is away"));
  await round();
  expect(messages).toEqual([textFor(8, "NotPublisher"), textFor(9, "the RPC is away")]);
});

describe("a round with much to do", () => {
  it("begins with those that hold the most", async () => {
    const azara = await deployAzara(chain);
    const { db, round } = await start(azara);
    const created: Address[] = [];
    for (const fund of [ETHER / 10n, 2n * ETHER, ETHER]) created.push((await open(azara, db, fixed(), { fund })).address);
    await chain.wait(PERIOD);
    await round();
    const sent = (await db.select().from(outboxTxs).orderBy(asc(outboxTxs.id))).map(({ toAddress }) => toAddress);
    expect(sent[0]).toBe(created[1]);
    expect(new Set(sent)).toEqual(new Set(created));
  });

  it("holds nobody up for an epoch that can't be computed, and raises an alarm when that lasts", async () => {
    const azara = await deployAzara(chain);
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    const call: PublicClient["call"] = (request) =>
      (request.data?.includes(token.slice(2)) === true ? Promise.reject(new Error("the connection broke")) : chain.reader.call(request));
    const { db, round, epochs, jobs, alerts } = await start(azara, { client: { ...chain.reader, call } });
    const broken = await open(azara, db, holders(token), { fund: 2n * ETHER });
    const fine = await open(azara, db, fixed(), { fund: ETHER / 10n });
    await chain.wait(PERIOD);
    await round();
    expect(await epochs(fine.address)).toMatchObject([{ status: "proposed" }]);
    expect(await jobs(broken.address)).toMatchObject([{ state: "building", attempt: 1, lastError: "the connection broke" }]);
    expect(alerts).toEqual([]);

    const failAgain = async (attempt: number) => {
      await db.update(epochJobs).set({ attempt, nextRunAt: new Date(0) }).where(eq(epochJobs.distributor, broken.address));
      await round();
      const [job] = await jobs(broken.address);
      expect(job).toMatchObject({ attempt: attempt + 1 });
      return ((job?.nextRunAt.getTime() ?? 0) - Date.now()) / 60_000;
    };
    expect(await failAgain(5)).toBeCloseTo(16, 0);
    expect(await failAgain(6)).toBeCloseTo(30, 0);
    expect(alerts).toEqual([]);
    expect(await failAgain(7)).toBeCloseTo(30, 0);
    expect(alerts).toEqual(["EPOCH_HELD"]);
  });
});

it("fails when no distributor could be read, and serves them as soon as that works again", async () => {
  const azara = await deployAzara(chain);
  const client = { ...chain.reader };
  const { db, index, publish, round, epochs } = await start(azara, { client });
  const { address } = await open(azara, db, fixed());
  await chain.wait(PERIOD);
  await index();
  const read = vi.spyOn(client, "readContract").mockRejectedValue(new Error("the state of that block is gone"));
  await expect(publish()).rejects.toThrow("no distributor could be read: the state of that block is gone");
  read.mockRestore();
  await round();
  expect(await epochs(address)).toMatchObject([{ status: "proposed" }]);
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
      proposals: await db
        .select({ purpose: outboxTxs.purpose, to: outboxTxs.toAddress, data: outboxTxs.data, txHash: outboxTxs.txHash, status: outboxTxs.status })
        .from(outboxTxs)
        .where(like(outboxTxs.purpose, "propose:%"))
        .orderBy(asc(outboxTxs.purpose)),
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

  /** The epoch that the publisher would propose with the rules of `fixed()`. */
  const honest = (startAt: bigint) => ({
    epochId: 1n, policyHash: hashPolicy(fixed()), periodStart: startAt, periodEnd: startAt + PERIOD, pool: ETHER,
    shares: shares(5).map(({ account, share }) => ({ account, share: BigInt(share) })),
  });

  it.each([["root", { root: `0x${"ab".repeat(32)}` }], ["total", { total: 1n }], ["number of recipients", { recipients: 4 }]] as const)(
    "knows it as well when only the %s is wrong, because the ledger alone decides who gets what", async (_, change) => {
      const azara = await deployAzara(chain);
      const { db, round, epochs, alerts } = await start(azara);
      const startAt = await chain.now();
      const { address } = await open(azara, db, fixed(), { startAt });
      await chain.wait(PERIOD);
      await azara.propose(address, honest(startAt), change);
      await round();
      expect(alerts).toEqual(["UNEXPECTED_PROPOSAL"]);
      expect(await epochs(address)).toMatchObject([{ status: "cancelled", cancelledAs: "publisher" }]);
    });

  /** An epoch that somebody else has proposed with our key, for nobody but themselves. `before` is the block before that. */
  const steal = async (azara: Azara, db: Db) => {
    const startAt = await chain.now();
    const { address } = await open(azara, db, fixed(), { startAt, reviewPeriod: 4_000n });
    await chain.wait(PERIOD);
    const before = await chain.client.getBlockNumber();
    await azara.propose(address, { ...honest(startAt), shares: [{ account: chain.address(11), share: 1n }] });
    return { address, before };
  };

  it("cancels such a proposal again when a server that is behind has made that fail", async () => {
    const azara = await deployAzara(chain);
    const client = { ...chain.reader };
    const { db, round, epochs, alerts } = await start(azara, { client });
    const { address, before } = await steal(azara, db);
    const data = encodeFunctionData({ abi: distributorAbi, functionName: "cancel", args: [1n] });
    vi.spyOn(client, "call").mockImplementationOnce(() => chain.reader.call({ account: chain.address(PUBLISHER), to: address, data, blockNumber: before }));
    await round();
    expect(await db.select().from(outboxTxs)).toMatchObject([{ purpose: `cancel:${address}:1`, status: "failed", error: "WrongStatus" }]);
    expect(await epochs(address)).toMatchObject([{ status: "proposed" }]);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "cancelled", cancelledAs: "publisher" }]);
    expect(alerts).toEqual(["UNEXPECTED_PROPOSAL"]);
  });

  it("cancels a confirmed one in the next round when the database could not store that", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, alerts, outbox } = await start(azara);
    const { address } = await steal(azara, db);
    await azara.attest(address, 1n, await readEpoch(address, 1n));
    vi.spyOn(outbox, "enqueue").mockRejectedValueOnce(new Error("No space left on device"));
    await round();
    expect(await db.select().from(outboxTxs)).toEqual([]);
    expect(await epochs(address)).toMatchObject([{ status: "review" }]);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "cancelled", cancelledAs: "publisher" }]);
    expect(alerts).toEqual(["UNEXPECTED_PROPOSAL"]);
  });

  it("takes a proposal for its own that it would have made itself, and writes its record again", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs, alerts } = await start(azara);
    const startAt = await chain.now();
    const { address } = await open(azara, db, fixed(), { startAt });
    await chain.wait(PERIOD);
    const { dataHash } = await azara.propose(address, honest(startAt));
    await round();
    await round();
    const [epoch, ...others] = await epochs(address);
    expect(others).toEqual([]);
    expect(await db.select().from(outboxTxs)).toMatchObject([{ purpose: `propose:${address}:1:${dataHash}`, status: "confirmed", txHash: epoch?.proposeTx }]);
    expect(await db.select().from(payouts)).toHaveLength(5);
    expect(alerts).toEqual([]);
  });

  /** A record from before every epoch, which shows that the outbox has lost nothing. */
  const addOldRecord = async ({ db, outbox }: Services, azara: Azara) => {
    await outbox.enqueue({ purpose: "something older", to: azara.factory, data: "0x" });
    await db.update(outboxTxs).set({ status: "confirmed", createdAt: new Date(0) });
  };

  it("waits for the rules of an epoch while they may be lost with everything else", async () => {
    for (const hasRecords of [false, true]) {
      const azara = await deployAzara(chain);
      const services = await start(azara);
      const { db, index, epochs, alerts, context } = services;
      if (hasRecords) await addOldRecord(services, azara);
      const startAt = await chain.now();
      const { address } = await azara.createDistributor({ policyHash: hashPolicy(fixed()), startAt, reviewPeriod: 4_000n });
      await chain.send(7, address, "0x", ETHER);
      await chain.wait(PERIOD);
      const { root, dataHash } = await azara.propose(address, honest(startAt));
      await azara.attest(address, 1n, { root, dataHash });
      await index();
      const look = async () => {
        await checkProposals(context, { later: new Map(), readAgain: new Set() }, await blockTime(chain.reader, "latest"), signal);
        return alerts;
      };
      expect(await look()).toEqual(hasRecords ? ["UNEXPECTED_PROPOSAL"] : []);
      if (hasRecords) continue;
      // Once somebody brings the file back, everything about the epoch is found out again.
      await savePolicy(db, fixed());
      expect(await look()).toEqual([]);
      expect(await epochs(address)).toMatchObject([{ status: "review" }]);
      expect(await db.select().from(outboxTxs)).toMatchObject([{ purpose: `propose:${address}:1:${dataHash}`, status: "confirmed" }]);
    }
  });

  it("knows it as well when the issuer was faster, unless all of its own records are gone", async () => {
    for (const hasRecords of [false, true]) {
      const azara = await deployAzara(chain);
      const services = await start(azara);
      const { db, round, epochs, alerts } = services;
      if (hasRecords) await addOldRecord(services, azara);
      const startAt = await chain.now();
      const { address } = await open(azara, db, fixed(), { startAt });
      await chain.wait(PERIOD);
      await azara.propose(address, { ...honest(startAt), shares: [{ account: chain.address(11), share: 1n }] });
      await azara.call(ISSUER, address, distributorAbi, "cancel", [1n]);
      await round();
      expect(await epochs(address)).toMatchObject([{ status: "cancelled", cancelledAs: "issuer" }]);
      expect(alerts).toEqual(hasRecords ? ["UNEXPECTED_PROPOSAL"] : []);
    }
  });

  it("knows a cancellation that somebody else made with our key, and proposes again a little later each time", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { db, round, jobs, epochs, alerts } = services;
    await addOldRecord(services, azara);
    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    await round();
    for (const [i, pause] of [0, 60_000, 120_000].entries()) {
      await azara.call(PUBLISHER, address, distributorAbi, "cancel", [BigInt(i + 1)]);
      const before = Date.now();
      await round();
      expect(new Set(alerts)).toEqual(new Set(["UNEXPECTED_CANCELLATION"]));
      const [job] = await jobs(address);
      expect(job).toMatchObject({ state: "building", epochId: i + 1 });
      const waits = (job?.nextRunAt.getTime() ?? 0) - before;
      expect(waits).toBeGreaterThanOrEqual(pause - 1_000);
      expect(waits).toBeLessThan(pause + 15_000);
      await hurry(db);
      await round();
      expect(await epochs(address)).toHaveLength(i + 2);
    }
    // A day later, somebody has seen it, or it has stopped.
    alerts.length = 0;
    await chain.wait(86_401);
    await round();
    expect(alerts).not.toContain("UNEXPECTED_CANCELLATION");
  });

  it("knows a cancellation that somebody else made with the key of the attester", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { database, db, round, jobs, alerts } = services;
    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    await round();
    await reject(azara, services, address, null);
    await round();
    // The attester has no records at all, so they may be what was lost.
    expect(alerts).toEqual([]);
    await database.attester.db.insert(reviews).values({
      distributor: azara.factory, epochId: 1, dataHash: "0x01", proposal: "0x01", attempt: 1, verdict: "attested", engineSha256: "0".repeat(64), checks: [],
      checkedAt: new Date(0),
    });
    await hurry(db);
    await round();
    expect(alerts).toEqual(["UNEXPECTED_CANCELLATION"]);
    await reject(azara, services, address, null);
    await round();
    expect(new Set(alerts)).toEqual(new Set(["UNEXPECTED_CANCELLATION", "EPOCH_HELD"]));
    expect((await jobs(address))[0]?.lastError).toBe("the attester rejected 2 proposals for this period, 2 of them without a record of its checks");
  });

  it("stops a confirmed epoch that it can't check before people can claim from it", async () => {
    const azara = await deployAzara(chain);
    const { db, index, epochs, alerts, context, store } = await start(azara);
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    const startAt = await chain.now();
    const { address } = await open(azara, db, holders(token), { startAt, reviewPeriod: 400n });
    await chain.wait(PERIOD);
    const { number: endBlock } = await blockTime(chain.reader, "latest");
    const [root, dataHash]: [Hex, Hex] = [`0x${"ab".repeat(32)}`, `0x${"cd".repeat(32)}`];
    await azara.call(PUBLISHER, address, distributorAbi, "propose", [{
      epochId: 1n, root, dataHash, total: ETHER, pool: ETHER, periodStart: startAt, periodEnd: startAt + PERIOD, startBlock: 1n, endBlock,
      recipients: 1, dataURI: "",
    }]);
    await azara.attest(address, 1n, { root, dataHash });
    await index();
    await store.forget(token); // it has to be read again, and that takes long
    const claimableAt = (await epochs(address))[0]?.claimableAt ?? 0n;
    const strangers: Strangers = { later: new Map(), readAgain: new Set() };
    const look = (timestamp: bigint) => checkProposals(context, strangers, { number: endBlock + 100n, timestamp }, signal);
    await look(claimableAt - 101n);
    expect(alerts).toEqual([]);
    expect(await db.select().from(outboxTxs)).toEqual([]);
    await look(claimableAt - 100n); // a quarter of the review period
    await look(claimableAt - 90n);
    expect(alerts).toEqual(["UNEXPECTED_PROPOSAL"]);
    expect(await db.select().from(outboxTxs)).toMatchObject([{ purpose: `cancel:${address}:1`, status: "queued" }]);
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
    const { address } = await open(azara, db, holders(token));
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

    // Without its ledger, nobody could claim from it.
    await lose();
    await look();
    expect(await store.nextBlock(token)).not.toBeNull();
    expect(alerts).toEqual(["RECOMPUTE_MISMATCH"]);
    expect(await db.select().from(outboxTxs).where(eq(outboxTxs.purpose, `cancel:${address}:1`))).toMatchObject([{ status: "queued" }]);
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

  it("empties only some splitters at a time, and only for what the distributor gets", async () => {
    const azara = await deployAzara(chain);
    const { db, round, epochs } = await start(azara);
    const { address } = await open(azara, db, fixed());
    /** A stranger's splitter for this distributor, with one ether in it. */
    const add = async (shareBps: number) => {
      await azara.call(9, azara.factory, factoryAbi, "createSplitter", [address, chain.address(9), shareBps]);
      const { args } = (await chain.client.getContractEvents({ abi: factoryAbi, address: azara.factory, eventName: "SplitterCreated", fromBlock: 0n })).at(-1) ?? {};
      if (args?.splitter === undefined) throw new Error("no splitter");
      await chain.send(7, args.splitter, "0x", ETHER);
      return args.splitter;
    };
    const greedy = await add(1);
    const others: Address[] = [];
    for (let i = 0; i < 23; i++) others.push(await add(5_000));
    const isFull = async (splitter: Address) => (await chain.client.readContract({ abi: splitterAbi, address: splitter, functionName: "pending" })) > 0n;
    const countFull = async () => (await Promise.all(others.map(isFull))).filter(Boolean).length;

    await chain.wait(PERIOD);
    await round();
    expect(await countFull()).toBe(3);
    // The splitters don't keep the epoch from being proposed in the same round.
    expect(await epochs(address)).toMatchObject([{ periodEnd: (await readEpoch(address, 1n)).periodEnd }]);
    await chain.wait(5);
    await round();
    expect(await countFull()).toBe(0);
    expect(await isFull(greedy)).toBe(true); // the distributor would get a ten-thousandth
  });

  it("leaves out a splitter that doesn't answer, and empties the others", async () => {
    const azara = await deployAzara(chain);
    const { db, round, alerts } = await start(azara);
    const withSplitter = async () => {
      const { splitter } = await open(azara, db, fixed(), { splitter: { beneficiary: chain.address(8), shareBps: 3_000 } });
      if (splitter === null) throw new Error("no splitter");
      await chain.send(7, splitter, "0x", ETHER);
      return splitter;
    };
    const [silent, other] = [await withSplitter(), await withSplitter()];
    await chain.client.setCode({ address: silent, bytecode: "0xfe" }); // fails with all the gas it gets
    await round();
    expect(await chain.client.readContract({ abi: splitterAbi, address: other, functionName: "pending" })).toBe(0n);
    expect(await chain.client.getBalance({ address: silent })).toBe(ETHER);
    expect(alerts).toEqual([]);
  });

  /** A distributor whose period is over, and one ether in its splitter. While `isAway` says so, the RPC can't tell what splitters hold. */
  const withSplitter = async (isAway: () => boolean) => {
    const azara = await deployAzara(chain);
    const question = encodeFunctionData({ abi: splitterAbi, functionName: "pending" }).slice(2);
    const client = createPublicClient({
      batch: { multicall: true }, cacheTime: 0, chain: chain.reader.chain,
      transport: custom({
        request: (request: Parameters<typeof chain.reader.request>[0]) =>
          (isAway() && JSON.stringify(request).includes(question) ? Promise.reject(new Error("the RPC is away")) : chain.reader.request(request)),
      }, { retryCount: 0 }),
    });
    const services = await start(azara, { client, slotSeconds: 10n ** 12n }); // the slot never ends
    const { address, splitter } = await open(azara, services.db, fixed(), { splitter: { beneficiary: chain.address(8), shareBps: 3_000 } });
    if (splitter === null) throw new Error("no splitter");
    await chain.send(7, splitter, "0x", ETHER);
    await chain.wait(PERIOD);
    return { ...services, address, pending: () => chain.client.readContract({ abi: splitterAbi, address: splitter, functionName: "pending" }) };
  };

  it("asks the splitters again in the next round when the RPC gave no answer, and no epoch waits for that", async () => {
    let isAway = true;
    const { address, pending, round, epochs, alerts } = await withSplitter(() => isAway);
    await round();
    expect(await pending()).toBe(ETHER);
    expect(await epochs(address)).toMatchObject([{ status: "proposed", pool: ETHER }]);
    isAway = false;
    await round();
    expect(await pending()).toBe(0n);
    expect(alerts).toEqual([]);
  });

  it("raises an alarm when the splitters could not be emptied for minutes", async () => {
    const { round, alerts } = await withSplitter(() => true);
    await round();
    expect(alerts).toEqual([]);
    const now = Date.now.bind(Date);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + 6 * 60_000);
    await round().finally(() => {
      clock.mockRestore();
    });
    expect(alerts).toEqual(["TASK_FAILING"]);
  });
});

describe("the key of the publisher", () => {
  const cancel = encodeFunctionData({ abi: distributorAbi, functionName: "cancel", args: [1n] });
  const release = encodeFunctionData({ abi: splitterAbi, functionName: "release" });

  it("signs nothing but what the publisher is there for, whatever the database says", async () => {
    const azara = await deployAzara(chain);
    const { db, context, index } = await start(azara);
    const { address, splitter } = await open(azara, db, fixed(), { splitter: { beneficiary: chain.address(8), shareBps: 3_000 } });
    if (splitter === null) throw new Error("no splitter");
    await index();
    const ask = (to: Address | null, data: Hex, value = 0n) => refuse(context, { to, data, value, createdAt: new Date() });
    const close = encodeFunctionData({ abi: distributorAbi, functionName: "close", args: [1n] });
    expect([await ask(address, cancel), await ask(address, close), await ask(splitter, release)]).toEqual([null, null, null]);

    const never = "the publisher never sends that";
    const claim = encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [1n, chain.address(9), 1n, []] });
    expect([await ask(address, claim), await ask(address, "0x"), await ask(address, cancel, 1n), await ask(null, cancel)]).toEqual([never, never, never, never]);

    const fake: Address = `0x${"fa".repeat(20)}`;
    expect(await ask(fake, cancel)).toBe(`no factory knows ${fake}`);
    const [row] = await db.select().from(distributors).where(eq(distributors.address, address));
    if (row === undefined) throw new Error("the distributor is not stored");
    await db.insert(distributors).values({ ...row, address: fake });
    expect(await ask(fake, cancel)).toBe(`no factory knows ${fake}`);
    // A contract that says yes to everything doesn't become a factory by standing in the database.
    const yes = await chain.deploy(DEPLOYER, "0x600a600c600039600a6000f3600160005260206000f3");
    await db.update(distributors).set({ factory: yes }).where(eq(distributors.address, fake));
    expect(await chain.client.readContract({ abi: factoryAbi, address: yes, functionName: "isDistributor", args: [fake] })).toBe(true);
    expect(await ask(fake, cancel)).toBe(`no factory knows ${fake}`);
    expect([await ask(address, release), await ask(splitter, cancel)]).toEqual([`no factory knows ${address}`, `no factory knows ${splitter}`]);
  });

  it("still serves the distributors of an older factory", async () => {
    const [azara, older] = [await deployAzara(chain), await deployAzara(chain)];
    const { db, context, index } = await start(azara);
    await registerFactory({ db, client: chain.reader, explorer: null }, 46_630, older.factory);
    const { address } = await open(older, db, fixed());
    await index();
    const request = { to: address, data: cancel, value: 0n, createdAt: new Date() };
    expect(await refuse(context, request)).toBe(`no factory knows ${address}`);
    context.config.olderFactories.push(older.factory);
    expect(await refuse(context, request)).toBeNull();
  });

  it("proposes an epoch that waited only while that still pays out what is there", async () => {
    const azara = await deployAzara(chain);
    const { db, context, index } = await start(azara);
    const startAt = await chain.now();
    const { address } = await open(azara, db, fixed(), { startAt });
    await index();
    const hash: Hex = `0x${"ab".repeat(32)}`;
    const proposal = (pool: bigint, waited = 6 * 60_000) => ({
      to: address,
      data: encodeFunctionData({
        abi: distributorAbi, functionName: "propose",
        args: [{
          epochId: 1n, root: hash, dataHash: hash, total: 1n, pool, periodStart: startAt, periodEnd: startAt + PERIOD, startBlock: 1n, endBlock: 2n,
          recipients: 1, dataURI: "",
        }],
      }),
      value: 0n,
      createdAt: new Date(Date.now() - waited),
    });
    const tooLate = "there is more to pay out by now";
    expect(await refuse(context, proposal(ETHER))).toBeNull();
    await chain.send(7, address, "0x", ETHER / 100n);
    expect(await refuse(context, proposal(ETHER))).toBe(tooLate);
    expect(await refuse(context, proposal(ETHER, 0))).toBeNull();
    expect(await refuse(context, { ...proposal(ETHER), data: cancel })).toBeNull();
    // One epoch pays out two ether at most, so what arrives above that changes nothing.
    await chain.send(7, address, "0x", 5n * ETHER);
    expect(await refuse(context, proposal(ETHER))).toBe(tooLate);
    expect(await refuse(context, proposal(2n * ETHER))).toBeNull();
  });
});

describe("a proposal that waits for a lower fee", () => {
  /** What the publisher would say if the fee went down now, after more than five minutes. */
  const ask = async ({ context: { db, outbox }, context }: Services) => {
    const [tx] = await createOutboxStore(db).open(outbox.sender);
    if (tx === undefined) throw new Error("no proposal waits");
    return await refuse(context, { ...tx, createdAt: new Date(Date.now() - 6 * 60_000) });
  };

  it("is sent while the attester excuses the periods that it leaves out, and computed again after that", async () => {
    const azara = await deployAzara(chain);
    const costly = await start(azara, { maxFee: 1n });
    const { database, db } = costly;
    const startAt = await chain.now();
    const { address } = await open(azara, db, fixed(), { startAt });
    await chain.wait(PERIOD);
    await costly.round();
    expect(await ask(costly)).toBeNull();
    await chain.wait(6n * PERIOD);
    expect(await ask(costly)).toBeNull();
    await chain.wait(PERIOD);
    expect(await ask(costly)).toBe("it leaves out a period that ended hours ago");

    const { round, epochs } = await start(azara, { database });
    await round();
    expect(await epochs(address)).toEqual([]);
    await hurry(db);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "proposed", periodStart: startAt, periodEnd: startAt + 8n * PERIOD }]);
  });

  it("passes the checks of the attester also when it goes out at the last moment", async () => {
    const azara = await deployAzara(chain);
    const costly = await start(azara, { maxFee: 1n });
    const { database, db } = costly;
    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    await costly.round();
    // The next period ends as well. More funds arrive hours later, and almost five minutes before the fee goes down.
    await chain.wait(PERIOD + 20_400n);
    await chain.send(7, address, "0x", ETHER);
    await chain.wait(290);
    const { context, round } = await start(azara, { database });
    await round();
    const state = { ...(await readDistributor(chain.reader, address, await chain.client.getBlockNumber())), factory: azara.factory };
    if (state.last === null) throw new Error("nothing was proposed");
    /** Stands in for the second engine, which has tests of its own. */
    const run = (bytes: Uint8Array) => {
      const { root, total, payouts: { length } } = computeEpoch(bytes);
      return Promise.resolve({ ok: true, root, total, count: BigInt(length), text: "" } as const);
    };
    const reviewer = { ...context, store: createTransferStore(db), engine: { sha256: "", run } };
    const { checks } = await review(reviewer, state, state.last, { withMoney: true, safe: await blockTime(chain.reader, "latest"), signal });
    expect(checks.filter(({ passed }) => !passed)).toEqual([]);
  });

  it("is compared with its own part of the funds when not every period fits into its ledger", async () => {
    const azara = await deployAzara(chain);
    const costly = await start(azara, { maxFee: 1n, maxTransfers: 2 });
    const { db, store } = costly;
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    await chain.wait(5);
    const startAt = await chain.now();
    const { address } = await open(azara, db, holders(token), { startAt });
    for (let i = 0; i < 3; i++) {
      await azara.transfer(4, token, chain.address(5), 100n);
      await chain.wait(PERIOD);
    }
    await costly.round();
    // Two of three periods, and nobody has paid anything in since.
    expect(await ask(costly)).toBeNull();
    await chain.send(7, address, "0x", ETHER / 10n);
    expect(await ask(costly)).toBe("there is more to pay out by now");
    // A new computation would now give the same periods a smaller part.
    await chain.wait(6n * PERIOD);
    expect(await ask(costly)).toBeNull();
    await chain.wait(PERIOD);
    expect(await ask(costly)).toBe(`it pays out ${(2n * ETHER) / 3n}, and by now the part of its periods is at most ${(11n * ETHER) / 20n}`);

    // Nothing else in the outbox may wait until the transfers are there again.
    await store.sumUp(token, (await store.nextBlock(token)) ?? 0n);
    expect(await ask(costly)).toContain("are summed up");
    await db.delete(policies);
    expect(await ask(costly)).toBe("the file of its rules is gone");
  });

  it("is not sent below the minimum of its rules when the issuer has taken the new ones back", async () => {
    const azara = await deployAzara(chain);
    const costly = await start(azara, { maxFee: 1n });
    const [old, lower] = [fixed({ minPool: String(ETHER) }), fixed()];
    const { address } = await open(azara, costly.db, old, { fund: ETHER / 2n });
    await savePolicy(costly.db, lower);
    await azara.call(ISSUER, address, distributorAbi, "schedulePolicy", [hashPolicy(lower)]);
    await chain.wait(PERIOD);
    await costly.round();
    expect(await ask(costly)).toBeNull();
    await azara.call(ISSUER, address, distributorAbi, "cancelScheduledPolicy");
    expect(await ask(costly)).toBe("it pays out less than the minimum of its rules");
  });

  it("is not sent above a limit that an operator has lowered since", async () => {
    const azara = await deployAzara(chain);
    const costly = await start(azara, { maxFee: 1n });
    const { database, db } = costly;
    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    await costly.round();
    const { context, round, jobs, epochs } = await start(azara, { database });
    const limit = ETHER / 2n;
    for (const asset of context.config.assets) asset.maxPool = limit;
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "building", lastError: `it pays out ${ETHER}, and the limit per epoch is ${limit} by now` }]);
    await hurry(db);
    await round();
    expect(await epochs(address)).toMatchObject([{ status: "proposed", pool: limit }]);
  });
});

describe("a database that is almost full", () => {
  /** How many gigabytes it could have, if it were full to this part. */
  const sizeFor = async (db: Db, share: number) => {
    const { rows } = await db.execute<{ bytes: string }>(sql`select pg_database_size(current_database())::text as bytes`);
    return Number(rows[0]?.bytes) / share / 1e9;
  };

  it("raises an alarm, and goes on with epochs that are small or pay out much", async () => {
    const azara = await deployAzara(chain);
    const { database, db } = await start(azara);
    const fits = async (share: number, bytes: number, pool: bigint) =>
      await createSpace(db, await sizeFor(db, share)).require(bytes, pool).then(() => true, (error: unknown) => (error as { code?: string }).code);
    const [nothing, whole] = [0n, 1_000_000n]; // of the limit per epoch
    expect(await fits(0.5, 1e9, nothing)).toBe(true);
    expect([await fits(0.8, 100_000, nothing), await fits(0.8, 100_001, nothing), await fits(0.8, 750_000_000, whole)]).toEqual([true, "CAPACITY_EXCEEDED", true]);
    expect([await fits(0.93, 10_000, nothing), await fits(0.93, 10_001, nothing)]).toEqual([true, "CAPACITY_EXCEEDED"]);
    expect([await fits(0.93, 75_000_000, whole), await fits(0.93, 75_010_001, whole)]).toEqual([true, "CAPACITY_EXCEEDED"]);
    expect(await fits(1.2, 1, whole)).toBe("CAPACITY_EXCEEDED");

    const { address } = await open(azara, db, fixed());
    await chain.wait(PERIOD);
    const full = await start(azara, { database, gigabytes: await sizeFor(db, 1.2) });
    await full.round();
    expect(await full.jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "CAPACITY_EXCEEDED", lastError: expect.stringContaining("% full") as string }]);
    expect(new Set(full.alerts)).toEqual(new Set(["LOW_SPACE", "EPOCH_HELD"]));
    const almost = await start(azara, { database, gigabytes: await sizeFor(db, 0.8) });
    await hurry(db);
    await almost.round();
    expect(await almost.epochs(address)).toMatchObject([{ status: "proposed" }]);
    expect(new Set(almost.alerts)).toEqual(new Set(["LOW_SPACE"]));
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

  it("keeps the second chance that an operator gives it while an attempt still runs", async () => {
    const azara = await deployAzara(chain);
    const { db, context, round, jobs } = await start(azara);
    const token = await azara.deployToken("SilentToken");
    await azara.mint(token, chain.address(4), 1_000n);
    const { address } = await open(azara, db, holders(token));
    await azara.call(DEPLOYER, token, parseAbi(["function shave(address account, uint256 amount)"]), "shave", [chain.address(4), 500n]);
    await chain.wait(PERIOD);
    for (let i = 0; i < 2; i++) await round();
    expect(await jobs(address)).toMatchObject([{ state: "held", lastErrorCode: "RECONCILIATION_FAILED" }]);
    await hurry(db);
    const search = context.finder.firstAtOrAfter.bind(context.finder);
    vi.spyOn(context.finder, "firstAtOrAfter").mockImplementationOnce(async (time) => {
      await releaseHold(db, address);
      return await search(time);
    });
    await round();
    expect(await jobs(address)).toMatchObject([{ state: "building", attempt: 0, lastErrorCode: null }]);
    expect(await db.select({ status: tokens.status }).from(tokens)).toEqual([{ status: "ok" }]);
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
