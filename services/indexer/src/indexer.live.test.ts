import { createReader } from "@azara/chain/clients";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { deployAzara, ISSUER, PUBLISHER } from "@azara/chain/testing/azara";
import type { Azara } from "@azara/chain/testing/azara";
import { distributors, chainCursors, chainEvents, claims, epochs, fundings, policies, splitters, tokens } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { balancesAt } from "@azara/chain/balances";
import { createKeeper } from "@azara/chain/transfers";
import { canonicalizePolicy, hashPolicy, proofFor, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Policy } from "@azara/protocol";
import { distributorAbi, splitterAbi } from "@azara/protocol/abi";
import { createLogger, createWatch } from "@azara/shared";
import { asc, eq } from "drizzle-orm";
import { custom, createPublicClient, erc20Abi, numberToHex } from "viem";
import type { PublicClient } from "viem";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { syncContracts } from "./contracts.ts";
import { noteWaiting, registerFactory } from "./factory.ts";
import { prune } from "./jobs/prune.ts";
import { neededFrom, syncTokens } from "./token.ts";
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
});

async function start(db: Db): Promise<void> {
  await registerFactory({ db, client: chain.reader, explorer: null }, 46630, azara.factory);
}

const alarms: string[] = [];
const watch = createWatch((code, message) => void alarms.push(`${code} ${message}`), "INDEXER_LAG", 0);

const sync = (db: Db, client: PublicClient = chain.reader, safeSeconds = 0n, options: { eventBlocksPerStep?: number } = {}) =>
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

type RawLog = { blockNumber: string; address: string; topics: string[] };

/** The same chain through an RPC whose log answers can be changed. */
function through(filter: (logs: RawLog[]) => unknown): PublicClient {
  return createPublicClient({
    chain: chain.reader.chain,
    cacheTime: 0,
    transport: custom({
      request: async (request: { method: string; params: unknown }) => {
        const answer: unknown = await chain.reader.request(request as Parameters<typeof chain.reader.request>[0]);
        return request.method === "eth_getLogs" ? filter(answer as RawLog[]) : answer;
      },
    }),
  });
}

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

it("a step ends after a number of blocks with events, and the next one goes on from there", async () => {
  const [db, whole] = [await newDatabase(), await newDatabase()];
  await start(db);
  await start(whole);
  await sync(whole);
  await sync(db, chain.reader, 0n, { eventBlocksPerStep: 3 });
  expect((await contents(whole)).events.length).toBeGreaterThan(20);
  expect(await contents(db)).toEqual(await contents(whole));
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

describe("tokens", () => {
  it("are read when a policy names them, and match the token itself", async () => {
    const db = await newDatabase();
    await start(db);
    const token = await azara.deployToken("StagingToken");
    const policy: Policy = {
      version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "holders-twab", token, exclude: [],
      periodSeconds: "3600", minPool: "1", minAmount: "0",
    };
    const policyHash = hashPolicy(policy);
    await azara.mint(token, chain.address(4), 1_000n);
    await azara.createDistributor({ policyHash, startAt: await chain.now() });
    await sync(db);
    const store = createTransferStore(db);
    const client = createReader({ chainId: 46630, urls: [chain.url], requestsPerSecond: 1_000 });
    const context: TokenContext = { db, client, store, explorer: null, keepFrom: createKeeper(client), watch, log };
    const balancesNow = (block: bigint) => store.read((view) => balancesAt(view, token, block));
    const safe = async () => {
      const { number, timestamp } = await chain.client.getBlock();
      return { number, timestamp };
    };
    await syncTokens(context, await safe(), signal);
    expect(await store.nextBlock(token)).toBeNull(); // nobody has published the policy yet

    await db.insert(policies).values({ hash: policyHash, body: policy, canonical: canonicalizePolicy(policy) });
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
