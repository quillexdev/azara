import { createReader } from "@azara/chain/clients";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { deployAzara, ISSUER } from "@azara/chain/testing/azara";
import type { Azara } from "@azara/chain/testing/azara";
import { distributors, chainCursors, chainEvents, claims, epochs, fundings, policies, splitters, tokens } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { balancesAt } from "@azara/chain/balances";
import { canonicalizePolicy, hashPolicy, proofFor, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Policy } from "@azara/protocol";
import { distributorAbi, splitterAbi } from "@azara/protocol/abi";
import { createLogger } from "@azara/shared";
import { asc, eq } from "drizzle-orm";
import { custom, createPublicClient, erc20Abi } from "viem";
import type { PublicClient } from "viem";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { syncContracts } from "./contracts.ts";
import { noteWaiting, registerFactory } from "./factory.ts";
import { prune } from "./jobs/prune.ts";
import { syncTokens } from "./token.ts";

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

const sync = (db: Db, client: PublicClient = chain.reader, safeSeconds = 0n) =>
  syncContracts({ db, client, config: config(safeSeconds), signal });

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

describe("an unreliable view of the chain", () => {
  /** The same chain through an RPC whose log answers can be changed. */
  function through(filter: (logs: { blockNumber: string }[]) => unknown): PublicClient {
    return createPublicClient({
      chain: chain.reader.chain,
      cacheTime: 0,
      transport: custom({
        request: async (request: { method: string; params: unknown }) => {
          const answer: unknown = await chain.reader.request(request as Parameters<typeof chain.reader.request>[0]);
          return request.method === "eth_getLogs" ? filter(answer as { blockNumber: string }[]) : answer;
        },
      }),
    });
  }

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
    const context = { db, client: createReader({ chainId: 46630, urls: [chain.url], requestsPerSecond: 1_000 }), explorer: null, log, signal };
    const safe = async () => {
      const { number, timestamp } = await chain.client.getBlock();
      return { number, timestamp };
    };
    await syncTokens(context, store, await safe());
    expect(await store.nextBlock(token)).toBeNull(); // nobody has published the policy yet

    await db.insert(policies).values({ hash: policyHash, body: policy, canonical: canonicalizePolicy(policy) });
    await syncTokens(context, store, await safe());
    for (let i = 5; i < 10; i++) await azara.transfer(4, token, chain.address(i), BigInt(i));
    await azara.transfer(5, token, chain.address(9), 5n);
    const now = await safe();
    await syncTokens(context, store, now);
    const balances = await balancesAt(store, token, now.number + 1n);
    for (let i = 4; i < 10; i++) {
      const expected = await chain.client.readContract({ abi: erc20Abi, address: token, functionName: "balanceOf", args: [chain.address(i)] });
      expect(balances.get(chain.address(i)) ?? 0n).toBe(expected);
    }
    expect(await db.select().from(tokens).where(eq(tokens.address, token))).toMatchObject([{ symbol: "StagingToken", decimals: 18, status: "ok" }]);
    await prune({ db, client: chain.reader, store }, now);
    expect(await balancesAt(store, token, now.number + 1n)).toEqual(balances);
    expect(await db.select().from(policies)).toHaveLength(1);
  });
});
