import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { deployAzara, ISSUER, PUBLISHER } from "@azara/chain/testing/azara";
import type { Azara } from "@azara/chain/testing/azara";
import {
  chainCursors, chainEvents, claims, contractArtifacts, distributors, epochs, factories, fundings, policies, sourceChecks, splitters, tokens,
} from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { balancesAt } from "@azara/chain/balances";
import { BlockFinder, blockTime } from "@azara/chain/blocks";
import { createKeeper, moneyBehind, TokenTooLarge } from "@azara/chain/transfers";
import { canonicalizePolicy, hashPolicy, proofFor, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { distributorAbi, splitterAbi } from "@azara/protocol/abi";
import { createLogger, createWatch } from "@azara/shared";
import { asc, eq, sql } from "drizzle-orm";
import {
  BlockNotFoundError, createPublicClient, createWalletClient, custom, erc20Abi, getContractAddress, http, numberToHex, pad, RpcRequestError,
} from "viem";
import type { PublicClient } from "viem";
import { afterAll, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { syncContracts } from "./contracts.ts";
import type { SyncContext } from "./contracts.ts";
import { rebuild } from "./events.ts";
import { noteWaiting, registerFactories, registerFactory } from "./factory.ts";
import { prune } from "./jobs/prune.ts";
import { verifySources } from "./jobs/verify-source.ts";
import { followedTokens, giveUpOn, neededFrom, readPayers, syncTokens } from "./token.ts";
import type { TokenContext } from "./token.ts";

const HOUR = 3_600n;
const signal = new AbortController().signal;
const log = createLogger("indexer", "test", "0000000");
log.level = "silent";

const databases: TestDatabase[] = [];
let chain: TestChain;
let azara: Azara;
let usd: Address;

async function newDatabase(): Promise<Db> {
  const database = await createTestDatabase(inject("postgresPort"));
  databases.push(database);
  return database.app.db;
}

beforeAll(async () => {
  chain = await startChain();
  azara = await deployAzara(chain);
  usd = await azara.deployToken("StagingUSD");
});
afterAll(async () => {
  chain.stop();
  await Promise.all(databases.map((database) => database.drop()));
});

const config = (safeSeconds = 0n) => ({
  assets: [
    { address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18, maxPool: 10n ** 21n },
    { address: usd, symbol: "SUSD", name: "Staging USD", decimals: 6, maxPool: 10n ** 12n },
  ],
  safeMode: { kind: "age", seconds: safeSeconds } as const,
  maxTransfers: 500_000,
  maxRecipients: 100_000,
});

async function start(db: Db): Promise<void> {
  await registerFactory({ db, client: chain.reader, explorer: null }, 46630, azara.factory);
}

const alarms: string[] = [];
const watch = createWatch((code, message) => void alarms.push(`${code} ${message}`), "INDEXER_LAG", 0);

const sync = (db: Db, client: PublicClient = chain.reader, safeSeconds = 0n, options: Partial<SyncContext> = {}) =>
  syncContracts({ db, client, config: config(safeSeconds), log, watch, signal, ...options });

/** Everything the events lead to, in a stable order. */
async function contents(db: Db) {
  return {
    events: await db.select().from(chainEvents).orderBy(asc(chainEvents.blockNumber), asc(chainEvents.logIndex)),
    distributors: await db.select().from(distributors).orderBy(asc(distributors.address)),
    splitters: await db.select().from(splitters).orderBy(asc(splitters.address)),
    epochs: await db.select().from(epochs).orderBy(asc(epochs.distributor), asc(epochs.id)),
    claims: await db.select().from(claims).orderBy(asc(claims.distributor), asc(claims.epochId), asc(claims.account)),
    fundings: await db.select().from(fundings).orderBy(asc(fundings.blockNumber), asc(fundings.logIndex)),
  };
}

function fixedPolicy(shares: { account: Address; share: bigint }[], asset: Address = ZERO_ADDRESS): Policy {
  return {
    version: "azara-policy-1", chainId: "46630", asset, mode: "fixed-split", periodSeconds: "3600", minPool: "1", minAmount: "0",
    shares: shares.map(({ account, share }) => ({ account, share: String(share) })),
  };
}

const people = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ account: `0x${(i + 1).toString(16).padStart(40, "e")}` as const, share: BigInt(i + 1) }));

describe("contract events", () => {
  it("of a factory that was replaced are found as well, also from nothing", async () => {
    const newer = await deployAzara(chain);
    const { address } = await azara.createDistributor({ policyHash: hashPolicy(fixedPolicy(people(2))), startAt: await chain.now() });
    const db = await newDatabase();
    await registerFactories({ db, client: chain.reader, explorer: null }, { chainId: 46_630, factory: newer.factory, olderFactories: [azara.factory] });
    await sync(db);
    expect((await contents(db)).distributors.map((row) => row.address)).toContain(address);
    const rows = await db.select().from(factories);
    expect(new Map(rows.map((row) => [row.address, row.retired]))).toEqual(new Map([[newer.factory, false], [azara.factory, true]]));
  });

  it("of an older factory are read while the next one doesn't exist yet, and those of the next one from its first block on", async () => {
    const deployer = 9;
    const next = getContractAddress({ from: chain.address(deployer), nonce: 0n }).toLowerCase() as Address;
    const db = await newDatabase();
    const factoryContext = { db, client: chain.reader, explorer: null };
    const both = { chainId: 46_630, factory: next, olderFactories: [azara.factory] };
    const { address } = await azara.createDistributor({ policyHash: hashPolicy(fixedPolicy(people(2))), startAt: await chain.now() });
    await noteWaiting(db, chain.reader, next);
    expect(await registerFactories(factoryContext, both)).toBe(false);
    await sync(db);
    expect((await contents(db)).distributors.map((row) => row.address)).toContain(address);
    // Nobody has taken over yet, so nobody is told to look for other operators.
    expect(await db.select().from(factories)).toMatchObject([{ address: azara.factory, retired: false }]);

    const newer = await deployAzara(chain, { deployer });
    expect(newer.factory).toBe(next);
    const first = await newer.createDistributor({ policyHash: hashPolicy(fixedPolicy(people(2))), startAt: await chain.now() });
    await sync(db); // the progress is beyond both by now
    expect(await registerFactories(factoryContext, both)).toBe(true);
    await sync(db);
    expect((await contents(db)).distributors.map((row) => row.address)).toEqual(expect.arrayContaining([address, first.address]));
    const rows = await db.select().from(factories);
    expect(new Map(rows.map((row) => [row.address, row.retired]))).toEqual(new Map([[next, false], [azara.factory, true]]));
  });

  it("lead to the state of the contracts, step by step and from zero", async () => {
    const db = await newDatabase();
    await start(db);
    const t0 = await chain.now();
    const shares = people(5);
    const policyHash = hashPolicy(fixedPolicy(shares));
    const beneficiary = chain.address(8);

    const { address, splitter } = await azara.createDistributor({
      policyHash, startAt: t0, splitter: { beneficiary, shareBps: 3_000 },
    });
    const inUsd = await azara.createDistributor({ policyHash: hashPolicy(fixedPolicy(shares, usd)), startAt: t0, asset: usd });
    await sync(db);
    if (splitter === null) throw new Error("no splitter");

    // Funds: directly, through the splitter, and in a token.
    await chain.send(7, address, "0x", 5n * 10n ** 18n);
    await chain.send(7, splitter, "0x", 10n ** 18n);
    await azara.call(7, splitter, splitterAbi, "release");
    await azara.mint(usd, inUsd.address, 900n);
    await azara.mint(usd, address, 77n); // a token that this distributor doesn't pay out
    await sync(db);
    const [fromWallet, fromSplitter, inToken, ...rest] = (await contents(db)).fundings;
    expect(rest).toEqual([]);
    expect(fromWallet).toMatchObject({ distributor: address, amount: 5n * 10n ** 18n, viaSplitter: false, fromAddress: chain.address(7) });
    expect(fromSplitter).toMatchObject({ distributor: address, amount: 3n * 10n ** 17n, viaSplitter: true, fromAddress: splitter });
    expect(inToken).toMatchObject({ distributor: inUsd.address, amount: 900n, fromAddress: ZERO_ADDRESS });
    expect((await contents(db)).splitters[0]).toMatchObject({ totalReceived: 10n ** 18n, totalShared: 3n * 10n ** 17n, beneficiary });

    // Epoch 1 is stopped by the issuer, epoch 2 pays out.
    await chain.wait(HOUR);
    const first = { epochId: 1n, policyHash, periodStart: t0, periodEnd: t0 + HOUR, pool: 10n ** 18n, shares };
    await azara.propose(address, first);
    await sync(db);
    await azara.call(ISSUER, address, distributorAbi, "cancel", [1n]);
    await sync(db);
    expect((await contents(db)).epochs[0]).toMatchObject({ id: 1, status: "cancelled", cancelledBy: chain.address(ISSUER) });
    expect((await contents(db)).distributors.find((row) => row.address === address)).toMatchObject({ nextPeriodStart: t0, epochCount: 1 });

    const second = await azara.propose(address, { ...first, epochId: 2n });
    await azara.attest(address, 2n, second);
    await chain.wait(20);
    for (const payout of second.payouts.slice(0, 3)) {
      await azara.call(9, address, distributorAbi, "claim", [2n, payout.account, payout.amount, proofFor(second.tree, payout.account)]);
    }
    await sync(db);

    // Everything an issuer can change.
    const nextPolicy = `0x${"77".repeat(32)}` as const;
    await azara.call(ISSUER, address, distributorAbi, "schedulePolicy", [nextPolicy]);
    await azara.call(ISSUER, address, distributorAbi, "cancelScheduledPolicy");
    await azara.call(ISSUER, address, distributorAbi, "schedulePolicy", [nextPolicy]);
    await azara.call(ISSUER, address, distributorAbi, "scheduleRoles", [chain.address(5), chain.address(6)]);
    await azara.call(ISSUER, address, distributorAbi, "transferOwnership", [chain.address(4)]);
    await azara.call(ISSUER, address, distributorAbi, "transferOwnership", [ZERO_ADDRESS]);
    await sync(db);
    expect((await contents(db)).distributors.find((row) => row.address === address)?.pendingOwner).toBeNull();
    await azara.call(ISSUER, address, distributorAbi, "transferOwnership", [chain.address(4)]);
    await sync(db);
    const pending = (await contents(db)).distributors.find((row) => row.address === address);
    expect(pending).toMatchObject({ pendingOwner: chain.address(4), pendingPolicy: { policyHash: nextPolicy }, policyHash });
    expect(pending?.pendingRoles).toMatchObject({ publisher: chain.address(5), attester: chain.address(6) });
    await azara.call(4, address, distributorAbi, "acceptOwnership");
    await chain.wait(700);
    await azara.call(9, address, distributorAbi, "applyRoles");
    await azara.call(9, address, distributorAbi, "close", [2n]);
    await azara.call(8, splitter, splitterAbi, "transferBeneficiary", [chain.address(10)]);
    await azara.call(10, splitter, splitterAbi, "acceptBeneficiary");
    await sync(db);

    // The rows say what the contracts say.
    const stepwise = await contents(db);
    const read = { abi: distributorAbi, address } as const;
    const [owner, publisher, attester, epochCount, nextPeriodStart, epoch] = await Promise.all([
      chain.client.readContract({ ...read, functionName: "owner" }),
      chain.client.readContract({ ...read, functionName: "publisher" }),
      chain.client.readContract({ ...read, functionName: "attester" }),
      chain.client.readContract({ ...read, functionName: "epochCount" }),
      chain.client.readContract({ ...read, functionName: "nextPeriodStart" }),
      chain.client.readContract({ ...read, functionName: "epoch", args: [2n] }),
    ]);
    expect(stepwise.distributors.find((row) => row.address === address)).toMatchObject({
      owner: owner.toLowerCase(), publisher: publisher.toLowerCase(), attester: attester.toLowerCase(),
      epochCount: Number(epochCount), nextPeriodStart, pendingOwner: null, pendingRoles: null,
    });
    expect(stepwise.epochs.find(({ id }) => id === 2)).toMatchObject({
      status: "closed", claimed: epoch.claimed, claimedCount: 3, total: epoch.total, root: epoch.root,
      claimableAt: epoch.claimableAt, expiresAt: epoch.expiresAt, recipients: 5n,
    });
    expect(stepwise.claims).toHaveLength(3);
    expect(stepwise.splitters[0]).toMatchObject({ beneficiary: chain.address(10) });

    const fresh = await newDatabase();
    await start(fresh);
    await sync(fresh);
    expect(await contents(fresh)).toEqual(stepwise);
  });

  it("start at the block where the wait for the factory began", async () => {
    const db = await newDatabase();
    await noteWaiting(db, chain.reader, azara.factory);
    const noted = await chain.client.getBlockNumber();
    await chain.wait(5);
    await noteWaiting(db, chain.reader, azara.factory);
    await start(db);
    const [cursor] = await db.select().from(chainCursors);
    expect(cursor).toMatchObject({ stream: "contracts", startBlock: noted, nextBlock: noted });
  });
});

type RawRequest = { method: string; params: unknown };
type RawLog = { blockNumber: string; address: string; topics: string[] };

/** The same chain through an RPC that treats requests in its own way. */
function via(answer: (request: RawRequest, ask: () => Promise<unknown>) => Promise<unknown>, reader = chain.reader): PublicClient {
  const ask = (request: RawRequest) => reader.request(request as Parameters<typeof reader.request>[0]);
  return createPublicClient({
    chain: reader.chain,
    cacheTime: 0,
    transport: custom({ request: (request: RawRequest) => answer(request, () => ask(request)) }, { retryCount: 0 }),
  });
}

/** One whose log answers can be changed, and that may refuse long ranges. */
const through = (filter: (logs: RawLog[]) => unknown, mostBlocks = Infinity): PublicClient =>
  via(async ({ method, params }, ask) => {
    if (method !== "eth_getLogs") return await ask();
    const [{ fromBlock, toBlock }] = params as [{ fromBlock: string; toBlock: string }];
    if (Number(toBlock) - Number(fromBlock) >= mostBlocks) throw new RpcRequestError({ body: {}, error: { code: -32_000, message: "range too large" }, url: "" });
    return filter((await ask()) as RawLog[]);
  });

describe("values that a stranger chooses", () => {
  it("are stored, however strange they are", async () => {
    const db = await newDatabase();
    await start(db);
    const policyHash = hashPolicy(fixedPolicy(people(1)));
    const { address } = await azara.createDistributor({ policyHash, startAt: await chain.now() });
    await chain.send(7, address, "0x", 10n);
    await chain.wait(HOUR);
    const periodStart = await chain.client.readContract({ abi: distributorAbi, address, functionName: "nextPeriodStart" });
    const most = 2n ** 64n - 1n;
    await azara.call(PUBLISHER, address, distributorAbi, "propose", [{
      epochId: 1n, root: `0x${"ab".repeat(32)}`, dataHash: `0x${"cd".repeat(32)}`, total: 1n, pool: 10n, periodStart, periodEnd: periodStart + 1n,
      startBlock: most - 1n, endBlock: most, recipients: 4_294_967_295, dataURI: `\0\u202e${"\0x".repeat(3_000)}`,
    }]);
    await sync(db);
    const [epoch] = await db.select().from(epochs).where(eq(epochs.distributor, address));
    expect(epoch).toMatchObject({ startBlock: most - 1n, endBlock: most, recipients: 4_294_967_295n, dataUri: `\u202e${"x".repeat(1_999)}` });
  });

  it("stop only the distributor that they belong to, until they can be read", async () => {
    const [db, honest] = [await newDatabase(), await newDatabase()];
    await start(db);
    const policyHash = hashPolicy(fixedPolicy(people(2)));
    const startAt = await chain.now();
    const [first, second] = [await azara.createDistributor({ policyHash, startAt }), await azara.createDistributor({ policyHash, startAt })];
    for (const { address } of [first, second, first]) await chain.send(7, address, "0x", 5n);
    // Nobody knows this event, so it can't be applied.
    const strange = through((logs) => logs.map((entry) =>
      entry.address === first.address && entry.topics.length === 2 ? { ...entry, topics: [`0x${"99".repeat(32)}`] } : entry));
    alarms.length = 0;
    await sync(db, strange);
    await sync(db, strange);
    const partial = await contents(db);
    expect(partial.distributors.map(({ address }) => address)).toContain(second.address);
    expect(partial.distributors.map(({ address }) => address)).not.toContain(first.address);
    expect(partial.fundings.at(-1)).toMatchObject({ distributor: second.address, amount: 5n });
    const [cursor] = await db.select().from(chainCursors);
    expect(cursor?.nextBlock).toBeLessThanOrEqual(first.receipt.blockNumber);
    expect(alarms).toContain(`INDEXER_LAG the events of ${first.address} could not be applied for minutes`);

    await sync(db);
    await start(honest);
    await sync(honest);
    expect(await contents(db)).toEqual(await contents(honest));
    const [after] = await db.select().from(chainCursors);
    expect(after?.nextBlock).toBe((await chain.client.getBlockNumber()) + 1n);
  });
});

it.each([
  ["blocks with events", { eventBlocksPerStep: 3 }],
  ["events", { eventsPerStep: 2 }],
  ["characters of data", { dataPerStep: 500 }],
])("a step ends after a number of %s, and the next one goes on from there", async (_, options) => {
  const [db, whole] = [await newDatabase(), await newDatabase()];
  await start(db);
  await start(whole);
  await sync(whole);
  await sync(db, through((logs) => logs, 40), 0n, options);
  expect((await contents(whole)).events.length).toBeGreaterThan(20);
  expect(await contents(db)).toEqual(await contents(whole));
});

it("a step that gets shorter while it is read leaves nothing out", async () => {
  const startAt = await chain.now();
  const begin = (await chain.client.getBlockNumber()) + 1n;
  const inEther = await azara.createDistributor({ policyHash: hashPolicy(fixedPolicy(people(2))), startAt });
  const inDollars = await azara.createDistributor({ policyHash: hashPolicy(fixedPolicy(people(2), usd)), startAt, asset: usd });
  // Two queries find these payments, and between them are blocks without any.
  for (let i = 1n; i <= 4n; i++) {
    await chain.send(7, inEther.address, "0x", i);
    await chain.client.mine({ blocks: 3 });
    await azara.mint(usd, inDollars.address, i);
    await chain.client.mine({ blocks: 5 });
  }
  const read = async (eventsPerStep: number, mostBlocks?: number) => {
    const db = await newDatabase();
    await start(db);
    await db.update(chainCursors).set({ nextBlock: begin });
    await sync(db, through((logs) => logs, mostBlocks), 0n, { eventsPerStep });
    return await contents(db);
  };
  const whole = await read(100);
  expect(whole.fundings).toHaveLength(8);
  for (const [eventsPerStep, mostBlocks] of [[2, 8], [4, 7], [5, 14], [6, 16]] as const) {
    expect(await read(eventsPerStep, mostBlocks)).toEqual(whole);
  }
});

describe("very many payments", () => {
  it("cost only a few requests for their times, because blocks share seconds", async () => {
    const db = await newDatabase();
    await start(db);
    const { address, receipt } = await azara.createDistributor({ policyHash: hashPolicy(fixedPolicy(people(2))), startAt: await chain.now() });
    await sync(db);
    for (let i = 0; i < 40; i++) await chain.send(7, address, "0x", 1n);
    // Every block of anvil has a second of its own. On Robinhood Chain, about ten blocks share one.
    const first = receipt.blockNumber;
    const { timestamp } = await blockTime(chain.reader, first);
    const timeOf = (block: bigint) => timestamp + (block - first) / 10n;
    let asked = 0;
    const client = via(async ({ method }, ask) => {
      if (method !== "eth_getBlockByNumber") return await ask();
      asked += 1;
      const block = (await ask()) as { number: Hex };
      return BigInt(block.number) < first ? block : { ...block, timestamp: numberToHex(timeOf(BigInt(block.number))) };
    });
    await sync(db, client);
    const own = (await contents(db)).events.filter((event) => event.distributor === address && event.blockNumber > first);
    expect(own.map((event) => event.blockTime)).toEqual(Array.from({ length: 40 }, (_, i) => timeOf(first + BigInt(i + 1))));
    expect(asked).toBeLessThan(25);
  });

  it("of nothing are left out, also those that an earlier version has stored", async () => {
    const db = await newDatabase();
    await start(db);
    const { address } = await azara.createDistributor({ policyHash: hashPolicy(fixedPolicy(people(2))), startAt: await chain.now() });
    const { logs: [empty], blockNumber } = await chain.send(7, address, "0x", 0n);
    await chain.send(7, address, "0x", 5n);
    if (empty === undefined) throw new Error("no event");
    const { timestamp: blockTime } = await chain.client.getBlock({ blockNumber });
    await sync(db, chain.reader, HOUR);
    const before = await contents(db);
    expect(before.fundings.filter((row) => row.distributor === address).map(({ amount }) => amount)).toEqual([5n]);
    expect(before.events.filter((event) => event.blockNumber === blockNumber)).toEqual([]);
    await db.insert(chainEvents).values({
      address, blockNumber, blockHash: empty.blockHash, logIndex: empty.logIndex, txHash: empty.transactionHash, topics: [...empty.topics], data: empty.data,
      distributor: address, blockTime,
    });
    await sync(db, chain.reader, HOUR);
    expect((await contents(db)).fundings).toEqual(before.fundings);
  });

  it("of nothing hold nobody up when a stranger fills a whole block with them", async () => {
    const own = await startChain();
    try {
      const theirs = await deployAzara(own);
      const choice = { policyHash: hashPolicy(fixedPolicy(people(2))), startAt: await own.now() };
      const { address } = await theirs.createDistributor(choice);
      // This contract spends half of its gas on payments, and the rest on the cheapest events that there are.
      const flood: Address = `0x${"f1".repeat(20)}`;
      const [payment, event] = ["5f5f5f5f5f855af150", "5f5fa0"]; // call(gas, target, 0, 0, 0, 0, 0) and log0(0, 0)
      const bytecode: Hex = `0x5f355b${payment.repeat(500)}62e4e1c05a116002575b${event.repeat(500)}620f42405a116111a05700`;
      await own.client.setCode({ address: flood, bytecode });
      const gas = 32_000_000n; // the limit of both networks, for a block and for a transaction
      await own.client.setBlockGasLimit({ gasLimit: gas });
      await own.client.mine({ blocks: 1 });
      const full = (await own.client.getBlockNumber()) + 1n;
      const stranger = createWalletClient({ account: own.account(7), transport: http(own.url) });
      await stranger.sendTransaction({ chain: null, to: flood, data: pad(address), gas });
      await expect.poll(() => own.client.getBlockNumber(), { timeout: 20_000 }).toBe(full);
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockReceipts", params: [numberToHex(full)] });
      const receipts = await fetch(own.url, { method: "POST", headers: { "content-type": "application/json" }, body });
      expect((await receipts.text()).length).toBeGreaterThan(10_485_760); // viem takes no more unless it is told to
      const later = await theirs.createDistributor(choice);

      // The official servers refuse a query that finds more than 10,000 events.
      const refusing = via(async ({ method, params }, ask) => {
        if (method !== "eth_getLogs") return await ask();
        const [{ fromBlock, toBlock }] = params as [{ fromBlock: Hex; toBlock: Hex }];
        if (BigInt(fromBlock) > full || BigInt(toBlock) < full) return await ask();
        throw new RpcRequestError({ body: {}, error: { code: -32_005, message: "logs matched by query exceeds limit of 10000" }, url: own.url });
      }, own.reader);
      const db = await newDatabase();
      await registerFactory({ db, client: own.reader, explorer: null }, 46_630, theirs.factory);
      await sync(db, refusing);
      const { distributors: known, fundings: paid } = await contents(db);
      expect(new Set(known.map((row) => row.address))).toEqual(new Set([address, later.address]));
      expect(paid).toEqual([]);
    } finally {
      own.stop();
    }
  });

  it("are played again in parts, also when one ends in the middle of a transaction", async () => {
    const db = await newDatabase();
    await start(db);
    const shares = people(3);
    const policyHash = hashPolicy(fixedPolicy(shares));
    const t0 = await chain.now();
    const { address, receipt } = await azara.createDistributor({ policyHash, startAt: t0 });
    await chain.send(7, address, "0x", 9n);
    await chain.wait(HOUR);
    await azara.propose(address, { epochId: 1n, policyHash, periodStart: t0, periodEnd: t0 + HOUR, pool: 9n, shares });
    await sync(db);
    const own = (await contents(db)).events.filter((event) => event.distributor === address);
    const [proposal, context] = own.slice(-2);
    const payment = own.at(-3);
    if (proposal === undefined || context === undefined || payment === undefined) throw new Error("events are missing");
    expect(proposal.txHash).toBe(context.txHash);
    // So many more payments in the block of the first one that the proposal is the last event of the first part.
    const extra = 10_000 - (own.length - 1);
    const payments = Array.from({ length: extra }, (_, i) => ({ ...payment, logIndex: payment.logIndex + 1 + i }));
    for (let at = 0; at < extra; at += 5_000) await db.insert(chainEvents).values(payments.slice(at, at + 5_000));
    const before = await contents(db);
    await db.transaction((tx) => rebuild(tx, address));
    const after = await contents(db);
    expect(after.epochs).toEqual(before.epochs);
    expect(after.distributors).toEqual(before.distributors);
    expect(after.fundings.filter((row) => row.distributor === address)).toHaveLength(extra + 1);
    expect(own[0]?.blockNumber).toBe(receipt.blockNumber);
  }, 60_000);
});

it("an asset that is taken out of the configuration stops nothing, although payments in it are stored", async () => {
  const [db, fresh] = [await newDatabase(), await newDatabase()];
  await start(db);
  await start(fresh);
  await chain.wait(HOUR);
  const { address } = await azara.createDistributor({ policyHash: hashPolicy(fixedPolicy(people(2), usd)), startAt: await chain.now(), asset: usd });
  const { blockNumber } = await azara.mint(usd, address, 5n);
  await sync(db, chain.reader, HOUR); // the payment is stored, but its block isn't safe yet
  const { assets, ...others } = config(HOUR);
  const withoutIt = { config: { ...others, assets: assets.filter((asset) => asset.address !== usd) } };
  await sync(db, chain.reader, HOUR, withoutIt);
  const later = await azara.createDistributor({ policyHash: hashPolicy(fixedPolicy(people(2))), startAt: await chain.now() });
  await chain.wait(2n * HOUR);
  await sync(db, chain.reader, HOUR, withoutIt);
  expect((await contents(db)).distributors.map((row) => row.address)).toContain(later.address);
  const [cursor] = await db.select().from(chainCursors);
  expect(cursor?.nextBlock).toBeGreaterThan(blockNumber);
  // With the asset it is as if nothing had happened.
  await sync(db, chain.reader, HOUR);
  await sync(fresh, chain.reader, HOUR);
  expect(await contents(db)).toEqual(await contents(fresh));
});

describe("very long events", () => {
  type Answer = { rows: object[] };
  type Query = (text: unknown, values?: unknown[], done?: (error: unknown, answer?: Answer) => void) => unknown;

  /** The most characters that one statement took to the database, or brought back from it, while `work` ran. */
  async function mostAtOnce(db: Db, work: () => Promise<unknown>): Promise<number> {
    const client = await (db as unknown as { $client: { connect: () => Promise<{ release: () => void }> } }).$client.connect();
    client.release();
    const everyClient = Object.getPrototypeOf(client) as { query: Query };
    const { query } = everyClient;
    let most = 0;
    const measure = (values: readonly unknown[]) => { most = Math.max(most, values.map(String).join("").length); };
    const measureAnswer = (answer?: Answer) => {
      measure(answer?.rows.flatMap((row) => Object.values(row) as unknown[]) ?? []);
      return answer;
    };
    everyClient.query = function (text, values = [], done) {
      measure(values);
      if (done === undefined) return (query.call(this, text, values) as Promise<Answer>).then(measureAnswer);
      return query.call(this, text, values, (error, answer) => { done(error, measureAnswer(answer)); });
    };
    try {
      await work();
    } finally {
      everyClient.query = query;
    }
    return most;
  }

  it("are stored, compared and played again without having many of them in memory", async () => {
    const db = await newDatabase();
    await start(db);
    const shares = people(2);
    const policyHash = hashPolicy(fixedPolicy(shares));
    const t0 = await chain.now();
    const { address } = await azara.createDistributor({ policyHash, startAt: t0 });
    await chain.send(7, address, "0x", 9n);
    await chain.wait(HOUR);
    for (let epochId = 1n; epochId <= 6n; epochId++) {
      await azara.propose(address, { epochId, policyHash, periodStart: t0, periodEnd: t0 + HOUR, pool: 9n, shares }, { dataURI: "a".repeat(20_000) });
      await azara.call(ISSUER, address, distributorAbi, "cancel", [epochId]);
    }
    // Every one of the six takes more than 40,000 characters, so a part holds two of them.
    const round = () => sync(db, chain.reader, HOUR, { dataPerStep: 100_000 });
    expect(await mostAtOnce(db, round)).toBeLessThan(150_000);
    const before = await contents(db);
    expect(before.epochs.filter((epoch) => epoch.distributor === address)).toHaveLength(6);
    // Nobody knows yet that these blocks stay, so they are compared again.
    expect(await mostAtOnce(db, round)).toBeLessThan(40_000);
    expect(await mostAtOnce(db, () => db.transaction((tx) => rebuild(tx, address, { dataAtOnce: 100_000 })))).toBeLessThan(150_000);
    expect(await contents(db)).toEqual(before);
  });
});

describe("money that arrives before the contract exists", () => {
  /** The same call gives the same address, so one can look it up and then go back in time. */
  async function foretell(create: () => Promise<{ address: Address }>): Promise<Address> {
    const id = await chain.client.snapshot();
    const { address } = await create();
    await chain.client.revert({ id });
    return address;
  }
  const paidTo = async (db: Db, address: Address) =>
    (await contents(db)).fundings.filter(({ distributor }) => distributor === address).map(({ amount }) => amount);

  it("is not listed, and holds nobody up, however it is read", async () => {
    const [db, late, whole] = [await newDatabase(), await newDatabase(), await newDatabase()];
    for (const each of [db, late, whole]) await start(each);
    const policyHash = hashPolicy(fixedPolicy(people(2), usd));
    const params = { policyHash, startAt: await chain.now(), asset: usd, salt: 1_000n };
    const address = await foretell(() => azara.createDistributor(params));
    for (let i = 1n; i <= 7n; i++) await azara.mint(usd, address, i);
    const other = await azara.createDistributor({ policyHash, startAt: await chain.now() });
    await sync(db);
    expect((await contents(db)).distributors.map((row) => row.address)).toContain(other.address);

    expect((await azara.createDistributor(params)).address).toBe(address);
    await azara.mint(usd, address, 8n);
    // Small steps, so that one of them ends between the early payments and the creation.
    await sync(late, chain.reader, 0n, { eventBlocksPerStep: 3 });
    await Promise.all([sync(db), sync(whole)]);
    expect(await paidTo(whole, address)).toEqual([8n]);
    expect(await contents(late)).toEqual(await contents(whole));
    expect(await contents(db)).toEqual(await contents(whole));
    expect(alarms.filter((alarm) => alarm.includes(address))).toEqual([]);
  });

  it("is not listed either when a reorganisation has taken the contract away", async () => {
    const [db, whole] = [await newDatabase(), await newDatabase()];
    await start(db);
    await start(whole);
    const params = { policyHash: hashPolicy(fixedPolicy(people(2), usd)), startAt: await chain.now(), asset: usd, salt: 1_001n };
    const { address } = await azara.createDistributor(params);
    await azara.mint(usd, address, 5n);
    await sync(db, chain.reader, HOUR);
    expect(await paidTo(db, address)).toEqual([5n]);

    await chain.client.request({ method: "anvil_reorg" as never, params: [2, []] as never });
    await azara.mint(usd, address, 6n);
    for (let round = 0; round < 2; round++) {
      await sync(db, chain.reader, HOUR);
      expect((await contents(db)).distributors.map((row) => row.address)).not.toContain(address);
      expect(await paidTo(db, address)).toEqual([]);
    }

    expect((await azara.createDistributor(params)).address).toBe(address);
    await azara.mint(usd, address, 7n);
    await sync(db, chain.reader, HOUR);
    await sync(whole, chain.reader, HOUR);
    expect(await paidTo(db, address)).toEqual([7n]);
    expect(await contents(db)).toEqual(await contents(whole));
  });
});

describe("an unreliable view of the chain", () => {
  it("a reorganisation removes what it undid", async () => {
    const db = await newDatabase();
    await start(db);
    const policyHash = hashPolicy(fixedPolicy(people(2)));
    const { address } = await azara.createDistributor({ policyHash, startAt: await chain.now() });
    await chain.send(7, address, "0x", 100n);
    await sync(db, chain.reader, HOUR);
    const before = await contents(db);
    await chain.send(7, address, "0x", 23n);
    await azara.call(ISSUER, address, distributorAbi, "transferOwnership", [chain.address(4)]);
    await sync(db, chain.reader, HOUR);
    expect((await contents(db)).fundings.filter((row) => row.distributor === address)).toHaveLength(2);

    await chain.client.request({ method: "anvil_reorg" as never, params: [2, []] as never });
    await sync(db, chain.reader, HOUR);
    expect(await contents(db)).toEqual(before);
  });

  it("a reorganisation can swap the events of two distributors", async () => {
    const [db, fresh] = [await newDatabase(), await newDatabase()];
    await start(db);
    const startAt = await chain.now();
    const policyHash = hashPolicy(fixedPolicy(people(2)));
    const [first, second] = [await azara.createDistributor({ policyHash, startAt }), await azara.createDistributor({ policyHash, startAt })];
    const fund = (from: number, to: Address, value: bigint) =>
      chain.client.request({
        method: "eth_sendTransaction",
        params: [{ from: chain.address(from), to, value: numberToHex(value), gas: "0x186a0", maxPriorityFeePerGas: numberToHex(BigInt(from) * 10n ** 9n), maxFeePerGas: "0x174876e800" }],
      } as never);
    /** Two payments in one block. The one with the higher tip comes first. */
    const together = async (a: Address, b: Address) => {
      await chain.client.setAutomine(false);
      try {
        await fund(8, a, 1n);
        await fund(7, b, 2n);
        await chain.client.mine({ blocks: 1 });
      } finally {
        await chain.client.setAutomine(true);
      }
    };
    const id = await chain.client.snapshot();
    await together(first.address, second.address);
    await sync(db, chain.reader, HOUR);
    const before = (await contents(db)).fundings.slice(-2);
    expect(before.map(({ distributor, amount }) => [distributor, amount])).toEqual([[first.address, 1n], [second.address, 2n]]);
    await chain.client.revert({ id });
    await together(second.address, first.address);
    await sync(db, chain.reader, HOUR);
    const after = (await contents(db)).fundings.slice(-2);
    expect(after.map(({ distributor, amount }) => [distributor, amount])).toEqual([[second.address, 1n], [first.address, 2n]]);
    expect(after.map(({ blockNumber, logIndex }) => [blockNumber, logIndex])).toEqual(before.map(({ blockNumber, logIndex }) => [blockNumber, logIndex]));
    await start(fresh);
    await sync(fresh, chain.reader, HOUR);
    expect(await contents(db)).toEqual(await contents(fresh));
  });

  it("does not take a gap in an answer for a reorganisation", async () => {
    const db = await newDatabase();
    await start(db);
    const { address } = await azara.createDistributor({ policyHash: hashPolicy(fixedPolicy(people(2))), startAt: await chain.now() });
    await chain.send(7, address, "0x", 100n);
    await sync(db, chain.reader, HOUR);
    const before = await contents(db);
    await expect(sync(db, through(() => []), HOUR)).rejects.toThrow("left out events");
    expect(await contents(db)).toEqual(before);
  });

  it("does not take a server that is a few blocks behind for a reorganisation", async () => {
    const db = await newDatabase();
    await start(db);
    await chain.wait(HOUR);
    const { address, receipt } = await azara.createDistributor({ policyHash: hashPolicy(fixedPolicy(people(2))), startAt: await chain.now() });
    await chain.send(7, address, "0x", 100n);
    await sync(db, chain.reader, HOUR);
    const before = await contents(db);
    // One server names the newest block. Another one answers everything else, and doesn't know the last two blocks yet.
    const isUnknown = (block: string) => block.startsWith("0x") && BigInt(block) >= receipt.blockNumber;
    const lagging = via(async ({ method, params }, ask) => {
      if (method === "eth_getBlockByNumber" && isUnknown((params as [string])[0])) return null;
      const answer = await ask();
      return method === "eth_getLogs" ? (answer as RawLog[]).filter(({ blockNumber }) => !isUnknown(blockNumber)) : answer;
    });
    await expect(sync(db, lagging, HOUR)).rejects.toThrow(BlockNotFoundError);
    expect(await contents(db)).toEqual(before);
  });

  it("puts an event in its place that turns up late", async () => {
    const db = await newDatabase();
    await start(db);
    const { address } = await azara.createDistributor({ policyHash: hashPolicy(fixedPolicy(people(2))), startAt: await chain.now() });
    const hidden = await azara.call(ISSUER, address, distributorAbi, "transferOwnership", [chain.address(4)]);
    await azara.call(ISSUER, address, distributorAbi, "transferOwnership", [chain.address(5)]);
    const partial = through((logs) => logs.filter((entry) => BigInt(entry.blockNumber) !== hidden.blockNumber));
    await sync(db, partial, HOUR);
    await sync(db, chain.reader, HOUR);
    const [row] = await db.select().from(distributors).where(eq(distributors.address, address));
    expect(row?.pendingOwner).toBe(chain.address(5));
    const fresh = await newDatabase();
    await start(fresh);
    await sync(fresh, chain.reader, HOUR);
    expect(await contents(fresh)).toEqual(await contents(db));
  });
});

const holders = (token: Address): Policy => ({
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "holders-twab", token, exclude: [],
  periodSeconds: "3600", minPool: "1", minAmount: "0",
});
const contextFor = (db: Db, client: PublicClient = chain.reader): TokenContext => {
  const finder = new BlockFinder(client);
  return {
    db, client, config: config(), store: createTransferStore(db), explorer: null, finder, keepFrom: createKeeper(finder),
    readAgain: new Map(), unanswered: new Map(), rounds: { round: 0, apart: new Set() }, watch, log,
  };
};
const save = (db: Db, policy: Policy) => db.insert(policies).values({ hash: hashPolicy(policy), body: policy, canonical: canonicalizePolicy(policy) });

describe("tokens", () => {
  it("are followed only for distributors that Azara can pay out for, and weighed by the money in them", async () => {
    const db = await newDatabase();
    await start(db);
    const [paid, idle, strange] = [await azara.deployToken("StagingToken"), await azara.deployToken("StagingToken"), await azara.deployToken("StagingToken")];
    for (const token of [paid, idle, strange]) await save(db, holders(token));
    const startAt = await chain.now();
    const inEther = await azara.createDistributor({ policyHash: hashPolicy(holders(paid)), startAt });
    const inDollars = await azara.createDistributor({ policyHash: hashPolicy(holders(paid)), startAt, asset: usd });
    await azara.createDistributor({ policyHash: hashPolicy(holders(idle)), startAt });
    await azara.createDistributor({ policyHash: hashPolicy(holders(strange)), startAt, asset: strange });
    await chain.send(7, inEther.address, "0x", 10n ** 18n); // a thousandth of the limit in `config`
    await azara.mint(usd, inDollars.address, 2n * 10n ** 9n); // two thousandths
    await sync(db);
    const context = contextFor(db);
    expect(new Set(await followedTokens(context))).toEqual(new Set([paid, idle]));
    const payers = await readPayers(context, await blockTime(chain.reader, "latest"));
    expect(new Set(payers.keys())).toEqual(new Set([paid, idle]));
    expect([moneyBehind(payers, paid), moneyBehind(payers, idle)]).toEqual([3_000n, 0n]);
  });

  it("don't look as if nobody waited for them while the RPC fails", async () => {
    const db = await newDatabase();
    await start(db);
    const token = await azara.deployToken("StagingToken");
    await save(db, holders(token));
    const { address } = await azara.createDistributor({ policyHash: hashPolicy(holders(token)), startAt: await chain.now() });
    await chain.send(7, address, "0x", 10n ** 18n);
    await sync(db);
    const safe = await blockTime(chain.reader, "latest");
    const away = via(({ method }, ask) => (method === "eth_call" ? Promise.reject(new Error("socket hang up")) : ask()));
    await expect(readPayers(contextFor(db, away), safe)).rejects.toThrow("socket hang up");
    // One that doesn't answer is another matter. It doesn't stop the others.
    const [known] = await db.select().from(distributors).where(eq(distributors.address, address));
    if (known === undefined) throw new Error("no distributor");
    await db.insert(distributors).values({ ...known, address: chain.address(5) });
    expect(moneyBehind(await readPayers(contextFor(db), safe), token)).toBe(1_000n);
  });

  it("get another chance a day after they took too much space", async () => {
    const db = await newDatabase();
    await start(db);
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    await save(db, holders(token));
    await azara.createDistributor({ policyHash: hashPolicy(holders(token)), startAt: await chain.now() });
    await sync(db);
    const context = contextFor(db);
    const { number, timestamp } = await chain.client.getBlock();
    const look = async () => {
      await syncTokens(context, { number, timestamp }, signal);
      return await context.store.nextBlock(token);
    };
    expect(await look()).toBe(number + 1n);
    await context.store.forget(token);
    await db.update(tokens).set({ status: "over_capacity" }).where(eq(tokens.address, token));
    expect(await look()).toBeNull();
    await db.update(tokens).set({ checkedAt: new Date(Date.now() - 25 * 3_600_000) });
    expect(await look()).toBe(number + 1n);
    expect(await db.select().from(tokens).where(eq(tokens.address, token))).toMatchObject([{ status: "ok" }]);
  });

  it("are given up when they take too much space, whether their names are known or not", async () => {
    const db = await newDatabase();
    const [named, unnamed] = [chain.address(1), chain.address(2)];
    await db.insert(tokens).values({ address: named, symbol: "T", name: "Token", decimals: 18 });
    for (const token of [named, unnamed]) await giveUpOn({ db, store: createTransferStore(db) }, new TokenTooLarge(token, "is too large"));
    const rows = await db.select().from(tokens);
    expect(new Map(rows.map(({ address, symbol, status }) => [address, [symbol, status]]))).toEqual(new Map([
      [named, ["T", "over_capacity"]], [unnamed, ["?", "over_capacity"]],
    ]));
  });

  it("are read when a policy names them, and match the token itself", async () => {
    const db = await newDatabase();
    await start(db);
    const token = await azara.deployToken("StagingToken");
    const policy = holders(token);
    const policyHash = hashPolicy(policy);
    await azara.mint(token, chain.address(4), 1_000n);
    await azara.createDistributor({ policyHash, startAt: await chain.now() });
    await sync(db);
    const context = contextFor(db);
    const { store } = context;
    const balancesNow = (block: bigint) => store.read((view) => balancesAt(view, token, block));
    const safe = async () => {
      const { number, timestamp } = await chain.client.getBlock();
      return { number, timestamp };
    };
    await syncTokens(context, await safe(), signal);
    expect(await store.nextBlock(token)).toBeNull(); // nobody has published the policy yet

    await save(db, policy);
    await syncTokens(context, await safe(), signal);
    for (let i = 5; i < 10; i++) await azara.transfer(4, token, chain.address(i), BigInt(i));
    await azara.transfer(5, token, chain.address(9), 5n);
    const now = await safe();
    await syncTokens(context, now, signal);
    const balances = await balancesNow(now.number + 1n);
    for (let i = 4; i < 10; i++) {
      const expected = await chain.client.readContract({ abi: erc20Abi, address: token, functionName: "balanceOf", args: [chain.address(i)] });
      expect(balances.get(chain.address(i)) ?? 0n).toBe(expected);
    }
    expect(await db.select().from(tokens).where(eq(tokens.address, token))).toMatchObject([{ symbol: "StagingToken", decimals: 18, status: "ok" }]);
    await prune(context, now, signal);
    expect(await balancesNow(now.number + 1n)).toEqual(balances);
    expect(await db.select().from(policies)).toHaveLength(1);

    // Everything from a month ago on stays, because a new distributor may start that far back.
    const month = 31n * 24n * HOUR;
    expect(await neededFrom(context, token, now)).toBe(0n);
    await chain.wait(month + 2n * HOUR);
    const later = await safe();
    const kept = await neededFrom(context, token, later);
    expect(kept).toBeLessThanOrEqual(now.number + 1n);
    expect(kept).toBeGreaterThan(0n);
  });
});

describe("the names of tokens", () => {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
  const list = (count: number) => Array.from({ length: count }, (_, i) => `0xbb${i.toString(16).padStart(38, "0")}` as Address);
  let created = 0;

  /** Distributors that were created so many days ago. Without a publisher they have one that isn't Azara's. */
  const add = (db: Db, rows: { asset: Address; days: number; publisher?: Address; policyHash?: Hex }[]) => {
    const [stranger, nothing]: [Address, Hex] = [`0x${"77".repeat(20)}`, `0x${"00".repeat(32)}`];
    return db.insert(distributors).values(rows.map(({ asset, days, publisher = stranger, policyHash = nothing }) => ({
      address: `0xaa${(++created).toString(16).padStart(38, "0")}` as Address,
      factory: azara.factory, owner: stranger, asset, publisher, attester: stranger, policyHash,
      reviewPeriod: 15n, claimWindow: 600n, roleDelay: 600n, staleAfter: 600n, startAt: 0n, nextPeriodStart: 0n, createdBlock: 0n, createdTx: nothing,
      createdTime: BigInt(Math.floor(ago(days).getTime() / 1_000)),
    })));
  };

  /** Each round returns the addresses that were asked for a name. The RPC fails for those in `broken`. */
  async function follow(db: Db) {
    const broken = new Set<Address>();
    let asked: Address[] = [];
    const client = via(async ({ method, params }, ask) => {
      const [address, block] = params as [Address, string?];
      if (method === "eth_getCode" && block === "latest") {
        asked.push(address);
        if (broken.has(address)) throw new Error("socket hang up");
      }
      return await ask();
    });
    const context = contextFor(db, client);
    const safe = await blockTime(chain.reader, "latest");
    const round = async (time = signal) => {
      asked = [];
      await syncTokens(context, safe, time);
      return asked;
    };
    return { round, broken, unanswered: context.unanswered };
  }

  it("are asked for a few at a time, and only while the round has time left", async () => {
    const db = await newDatabase();
    const assets = list(70); // there is no contract at any of them
    await add(db, assets.map((asset) => ({ asset, days: 0 })));
    const { round } = await follow(db);
    await expect(round(AbortSignal.abort())).rejects.toThrow();
    expect(await db.select().from(tokens)).toEqual([]);
    const rounds = [await round(), await round(), await round(), await round()];
    expect(rounds.map(({ length }) => length)).toEqual([30, 30, 10, 0]);
    expect(new Set(rounds.flat())).toEqual(new Set(assets));
    // `unreliable` would say that balances don't add up, and nobody knows that about these.
    expect(new Set((await db.select().from(tokens)).map(({ symbol, status }) => `${symbol} ${status}`))).toEqual(new Set(["? ok"]));
  });

  it("are asked for first where Azara needs them, then where somebody waits longest, and again after ever longer pauses", async () => {
    const db = await newDatabase();
    await start(db);
    const token = await azara.deployToken("StagingToken");
    await save(db, holders(token));
    const [newer, older, resting, due, renamed] = list(5) as [Address, Address, Address, Address, Address];
    await add(db, [
      { asset: newer, days: 0.5 }, { asset: older, days: 2 }, { asset: resting, days: 9 }, { asset: due, days: 9 },
      { asset: renamed, days: 9 }, { asset: renamed, days: 5 },
      { asset: usd, days: 0.5 }, { asset: ZERO_ADDRESS, days: 0, publisher: chain.address(PUBLISHER), policyHash: hashPolicy(holders(token)) },
    ]);
    const nobody = { symbol: "?", name: "", decimals: 0 };
    await db.insert(tokens).values([
      { address: resting, ...nobody, checkedAt: ago(4.5) }, // asked 4.5 days after it came, so the pause is a day longer than that
      { address: due, ...nobody, checkedAt: ago(5.5) }, // asked after 3.5 days, so it has waited for one day since the pause ended
      { address: renamed, ...nobody, checkedAt: ago(5.5) }, // the same, but another distributor has named it since then
    ]);
    const { round } = await follow(db);
    expect(await round()).toEqual([usd, token, renamed, older, due, newer]);
  });

  it("are asked for again after 1, 2, 4, 8 and 16 days, then every 30 days, and anew once somebody else names the address", async () => {
    const db = await newDatabase();
    const [asset] = list(1) as [Address];
    await add(db, [{ asset, days: 0 }]);
    const { round } = await follow(db);
    const askedOn: number[] = [];
    for (let day = 0; day <= 95; day++) {
      if ((await round()).length > 0) askedOn.push(day);
      if (day === 91) await add(db, [{ asset, days: 0 }]);
      // Ten minutes more than a day, so that it doesn't matter how long this test takes.
      await db.update(tokens).set({ checkedAt: sql`${tokens.checkedAt} - interval '87000 seconds'` });
      await db.update(distributors).set({ createdTime: sql`${distributors.createdTime} - 87000` });
    }
    expect(askedOn).toEqual([0, 1, 3, 7, 15, 31, 61, 91, 92, 94]);
  });

  it("don't clear a token whose balances don't add up, only an address that was marked because it gave no answer", async () => {
    const db = await newDatabase();
    const [lying, silent] = list(2) as [Address, Address];
    // It answers every question with the number 1, so it has neither a symbol nor a name.
    await chain.client.setCode({ address: lying, bytecode: "0x600160005260206000f3" });
    await add(db, [{ asset: lying, days: 9 }, { asset: silent, days: 9 }]);
    await db.insert(tokens).values([
      { address: lying, symbol: "?", name: lying, decimals: 1, checkedAt: ago(20), status: "unreliable" }, // by the publisher
      { address: silent, symbol: "?", name: silent, decimals: 0, checkedAt: ago(0.5), status: "unreliable" }, // by an earlier version
    ]);
    const { round } = await follow(db);
    expect(await round()).toContain(lying);
    const rows = await db.select().from(tokens);
    expect(new Map(rows.map(({ address, status }) => [address, status]))).toEqual(new Map([[lying, "unreliable"], [silent, "ok"]]));
  });

  it("don't wait for an address that the RPC fails to ask", async () => {
    const db = await newDatabase();
    const [bad, good, late] = list(3) as [Address, Address, Address];
    await add(db, [{ asset: bad, days: 9 }, { asset: good, days: 1 }]);
    const { round, broken, unanswered } = await follow(db);
    broken.add(bad);
    expect(await round()).toEqual([bad]); // the RPC may be away, so nobody else is asked in this round
    expect([await round(), await round()]).toEqual([[good], []]);
    await add(db, [{ asset: late, days: 0 }]);
    const letTimePass = () => unanswered.set(bad, Date.now() - 2 * 3_600_000);
    letTimePass();
    expect(await round()).toEqual([late, bad]);
    broken.clear();
    expect(await round()).toEqual([]);
    letTimePass();
    expect(await round()).toEqual([bad]);
    expect(unanswered.size).toBe(0);
    expect(await db.select().from(tokens)).toHaveLength(3);
  });
});

describe("the source of a new contract", () => {
  const address: Address = `0x${"ab".repeat(20)}`;

  /** A contract that waits, an explorer and Sourcify. Returns what is stored after each look. */
  async function waiting(explorer: { isVerified: () => Promise<boolean>; submitSource: () => Promise<void> }, verify: () => Promise<void>) {
    const db = await newDatabase();
    await db.insert(contractArtifacts).values({ name: "AzaraDistributor", commit: "0000000", standardJson: { language: "Solidity" }, abi: [], bytecode: "0x00" });
    await db.insert(sourceChecks).values({ address, name: "AzaraDistributor", constructorArgs: "0x" });
    const sourcify = { isVerified: () => Promise.resolve(false), verify: vi.fn(verify) };
    const look = async () => {
      await db.update(sourceChecks).set({ nextRunAt: new Date(0) });
      await verifySources({ db, explorer, sourcify, log }, signal);
      return (await db.select().from(sourceChecks))[0];
    };
    return { look, sourcify };
  }

  it("goes to the explorer, which shows it a while later", async () => {
    let isShown = false;
    const submitSource = vi.fn(() => Promise.resolve());
    const { look, sourcify } = await waiting({ isVerified: () => Promise.resolve(isShown), submitSource }, () => Promise.resolve());
    expect(await look()).toMatchObject({ state: "waiting", attempt: 1, lastError: null });
    isShown = true;
    expect(await look()).toMatchObject({ state: "verified" });
    expect(submitSource).toHaveBeenCalledTimes(1);
    expect(sourcify.verify).not.toHaveBeenCalled();
  });

  it("goes to Sourcify when the explorer turns servers away, or never shows it", async () => {
    const refuses = await waiting({ isVerified: () => Promise.reject(new Error("status 403")), submitSource: () => Promise.resolve() }, () => Promise.resolve());
    expect(await refuses.look()).toMatchObject({ state: "verified", attempt: 0 });
    const silent = await waiting({ isVerified: () => Promise.resolve(false), submitSource: () => Promise.resolve() }, () => Promise.resolve());
    await silent.look();
    expect(await silent.look()).toMatchObject({ state: "waiting", attempt: 2 });
    expect(await silent.look()).toMatchObject({ state: "verified" });
  });

  it("is given up when nobody takes it", async () => {
    const { look } = await waiting({ isVerified: () => Promise.reject(new Error("status 403")), submitSource: () => Promise.resolve() }, () => Promise.reject(new Error("no match")));
    for (let attempt = 1; attempt <= 6; attempt++) expect(await look()).toMatchObject({ state: "waiting", attempt, lastError: "Error: no match" });
    expect(await look()).toMatchObject({ state: "given_up" });
  });
});
