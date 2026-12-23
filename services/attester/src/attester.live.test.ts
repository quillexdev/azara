// The attester against a private chain, a real database and the published second engine.
// The honest proposals come from the real publisher, the false ones from its key.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BlockFinder, safeBlock } from "@azara/chain/blocks";
import type { ChainConfig } from "@azara/chain/config";
import { Explorer } from "@azara/chain/explorer";
import { buildLedgerInput, findWindow } from "@azara/chain/snapshot";
import { createKeeper } from "@azara/chain/transfers";
import { Rounds } from "@azara/chain/turns";
import { ATTESTER, DEPLOYER, deployAzara, ISSUER, PUBLISHER } from "@azara/chain/testing/azara";
import type { Azara, NewDistributor } from "@azara/chain/testing/azara";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { Outbox } from "@azara/chain/tx";
import { createOutboxStore, createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { chainCursors, knownDistributors, ledgers, outboxTxs, policies, reviews, tokenTransfers } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { canonicalizePolicy, computeEpoch, hashPolicy, writeLedger, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, FixedPolicy, Hex, HoldersPolicy, LedgerInput, Policy } from "@azara/protocol";
import { distributorAbi, EPOCH_STATUSES } from "@azara/protocol/abi";
import { createLogger, createWatch } from "@azara/shared";
import { asc, eq, sql } from "drizzle-orm";
import { encodeEventTopics, encodeFunctionData, erc20Abi, parseAbi } from "viem";
import type { PublicClient } from "viem";
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished, vi } from "vitest";
import { registerFactory } from "../../indexer/src/factory.ts";
import { createTestIndexer } from "../../indexer/src/testing/index.ts";
import { packLedger, storeLedger } from "../../publisher/src/jobs.ts";
import { createRound } from "../../publisher/src/round.ts";
import { createSpace } from "../../publisher/src/space.ts";
import { loadEngine } from "./engine.ts";
import type { Engine } from "./engine.ts";
import { rememberTokens, syncDistributors, syncTokens, tidyUp } from "./follow.ts";
import type { FollowContext } from "./follow.ts";
import { readPolicy } from "./review.ts";
import { attestRound, nameOf, readStates, refuse, runRound } from "./submit.ts";
import type { Attester } from "./submit.ts";

const ETHER = 10n ** 18n;
const PERIOD = 3_600n;
const ENGINE = fileURLToPath(new URL("../../../engine", import.meta.url));
const { signal } = new AbortController();
const log = createLogger("attester", "test", "0000000");
log.level = "silent";

let chain: TestChain;
let engine: Engine;
const opened: TestDatabase[] = [];

beforeAll(async () => {
  execFileSync("node", [fileURLToPath(new URL("../fetch-engine.mjs", import.meta.url))], { stdio: "inherit" });
  const { engineSha256 } = JSON.parse(readFileSync(path.join(ENGINE, "release.json"), "utf8")) as { engineSha256: string };
  [chain, engine] = await Promise.all([startChain(), loadEngine({ directory: ENGINE, url: "http://127.0.0.1:1/", sha256: engineSha256 })]);
});
afterAll(async () => {
  await Promise.all(opened.map(({ drop }) => drop()));
  chain.stop();
});

type Options = { database?: TestDatabase; client?: PublicClient; assets?: Address[]; maxTransfers?: number; patienceMs?: number };

/** The indexer, the publisher and the attester, each with the rights that it has in production. */
async function start(azara: Azara, options: Options = {}) {
  const { client = chain.reader, assets = [], maxTransfers = 500_000, patienceMs = 60_000 } = options;
  const database = options.database ?? (await createTestDatabase(inject("postgresPort")));
  if (options.database === undefined) {
    opened.push(database);
    await registerFactory({ db: database.app.db, client: chain.reader, explorer: null }, 46_630, azara.factory);
  }
  const config: ChainConfig = {
    appEnv: "rehearsal", chainId: 46_630, factory: azara.factory, olderFactories: [], allowedPeriods: [PERIOD], safeMode: { kind: "age", seconds: 0n },
    explorerUrl: null, explorerApiUrl: null, requestsPerSecond: 1_000, maxTransfers, maxRecipients: 100_000,
    assets: [ZERO_ADDRESS, ...assets].map((address) => ({ address, symbol: "X", name: "X", decimals: 18, maxPool: 2n * ETHER })),
  };

  const app = database.app.db;
  const appStore = createTransferStore(app);
  const publish = createRound({
    db: app, client: chain.reader, config, log, finder: new BlockFinder(chain.reader), publicApiUrl: "https://api.example", alert: () => undefined, space: createSpace(app, 100),
    outbox: new Outbox({ store: createOutboxStore(app), client: chain.reader, account: chain.account(PUBLISHER), maxFee: ETHER, receiptWaitMs: 500 }),
  }, { slotSeconds: 1n });
  const index = createTestIndexer({ db: app, client: chain.reader, config, log });

  const { db } = database.attester;
  const store = createTransferStore(db);
  const alerts: string[] = [];
  const finder = new BlockFinder(client);
  const decided: Attester["decided"] = new Map();
  const context: Attester = {
    db, client, finder, store, config, engine, log, decided, strange: new Map(), rounds: new Rounds(), alert: (code) => alerts.push(code),
    outbox: new Outbox({
      store: createOutboxStore(db), client, account: chain.account(ATTESTER), maxFee: ETHER, receiptWaitMs: 500, patienceMs,
      refuse: (tx) => Promise.resolve(refuse({ decided }, tx)),
    }),
  };
  const follow: FollowContext = {
    db, client, config, store, finder, explorer: null, keepFrom: createKeeper(finder), givenUp: new Map(), waiting: new Map(), log,
    readAgain: new Map(), rounds: { round: 0, apart: new Set() },
    watch: createWatch(() => undefined, "TASK_FAILING"), tokenOf: rememberTokens((hash) => readPolicy(db, hash).catch(() => null)),
  };
  /** Finds its distributors, and reads the transfers of their tokens. In the service, another loop does this. */
  const read = async () => {
    await syncDistributors({ db, client, explorer: null }, config, signal);
    const states = await readStates(context);
    const safe = await safeBlock(client, config.safeMode).catch(() => null);
    if (safe !== null) await syncTokens(follow, states, safe, signal);
    return states;
  };
  return {
    database, db, app, appStore, store, alerts, config, index, context, follow, read,
    publish: async () => {
      await index();
      await publish(signal);
    },
    /** One round of the attester. */
    attest: async () => {
      const states = await read();
      await attestRound(context, states, signal);
      return states.map(({ address }) => address);
    },
    reviews: (distributor: Address) => db.select().from(reviews).where(eq(reviews.distributor, distributor)).orderBy(asc(reviews.epochId)),
    /** Skips the pause before the second look, and the one before a strange epoch is looked at again. */
    hurry: async () => {
      context.strange.clear();
      await db.update(reviews).set({ checkedAt: new Date(0) });
    },
  };
}
type Services = Awaited<ReturnType<typeof start>>;

const fixed = (change: Partial<FixedPolicy> = {}): Policy => ({
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "fixed-split",
  shares: [1, 2, 3].map((i) => ({ account: `0x${String(i).padStart(40, "0")}`, share: String(i) })),
  periodSeconds: String(PERIOD), minPool: "1000", minAmount: "0", ...change,
});
const holders = (token: Address, change: Partial<HoldersPolicy> = {}): Policy => ({
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "holders-twab", token, exclude: [],
  periodSeconds: String(PERIOD), minPool: "1000", minAmount: "0", ...change,
});

async function savePolicy(db: Db, policy: Policy): Promise<void> {
  await db.insert(policies).values({ hash: hashPolicy(policy), body: policy, canonical: canonicalizePolicy(policy) }).onConflictDoNothing();
}

/** A distributor whose first period starts now, with one ether in it. */
async function open(azara: Azara, { app }: Services, policy: Policy, options: Partial<NewDistributor> = {}): Promise<Address> {
  await savePolicy(app, policy);
  const { address } = await azara.createDistributor({ policyHash: hashPolicy(policy), startAt: await chain.now(), ...options });
  await chain.send(7, address, "0x", ETHER);
  return address;
}

const readEpoch = (address: Address, id = 1n) => chain.client.readContract({ abi: distributorAbi, address, functionName: "epoch", args: [id] });
const statusOf = async (address: Address, id = 1n) =>
  EPOCH_STATUSES[await chain.client.readContract({ abi: distributorAbi, address, functionName: "statusOf", args: [id] })];
const nextStartOf = (address: Address) => chain.client.readContract({ abi: distributorAbi, address, functionName: "nextPeriodStart" });
const transactionsOf = (index: number) => chain.client.getTransactionCount({ address: chain.address(index) });

/** Two holders who trade during a period that has just ended. */
async function withHolders(azara: Azara, services: Services) {
  const token = await azara.deployToken("StagingToken");
  for (const holder of [4, 5]) await azara.mint(token, chain.address(holder), 1_000n * ETHER);
  const policy = holders(token);
  const distributor = await open(azara, services, policy);
  await azara.transfer(5, token, chain.address(6), 500n * ETHER);
  await chain.wait(PERIOD);
  return { token, policy, distributor };
}

type Forgery = {
  /** Changes what goes into the ledger. */
  input?: (input: LedgerInput) => LedgerInput;
  /** Changes what goes to the contract. */
  proposal?: Partial<{ root: Hex; total: bigint; pool: bigint; startBlock: bigint; endBlock: bigint; recipients: number }>;
  /** Changes what is stored, or stores nothing. */
  stored?: (bytes: Uint8Array) => Uint8Array | null;
};

/** What somebody with the publisher's key, and its rights in the database, could do. */
async function forge(azara: Azara, services: Services, distributor: Address, policy: Policy, forgery: Forgery): Promise<void> {
  const { app, appStore, index, config } = services;
  await index();
  const read = { abi: distributorAbi, address: distributor } as const;
  const periodStart = await nextStartOf(distributor);
  const epochId = (await chain.client.readContract({ ...read, functionName: "epochCount" })) + 1n;
  const pool = await chain.client.readContract({ ...read, functionName: "available" });
  const safe = await safeBlock(chain.reader, config.safeMode);
  const periodEnd = periodStart + ((safe.timestamp - periodStart) / PERIOD) * PERIOD;
  const window = await findWindow(new BlockFinder(chain.reader), { start: periodStart, end: periodEnd }, safe);
  const honest = await buildLedgerInput({
    store: appStore, chainId: 46_630n, distributor, epochId, policy, policyHash: hashPolicy(policy), periodStart, periodEnd, window, pool,
    maxTransfers: 500_000,
  });
  const input = forgery.input?.(honest) ?? honest;
  const bytes = writeLedger(input);
  const result = computeEpoch(bytes);
  const { root, dataHash, total } = result;
  await azara.call(PUBLISHER, distributor, distributorAbi, "propose", [{
    epochId, root, dataHash, total, pool: input.pool, periodStart: input.periodStart, periodEnd: input.periodEnd,
    startBlock: input.startBlock, endBlock: input.endBlock, recipients: result.payouts.length, dataURI: "", ...forgery.proposal,
  }]);
  const stored = forgery.stored === undefined ? bytes : forgery.stored(bytes);
  if (stored === null) return;
  const built = { input, bytes: stored, result };
  const packed = await packLedger(built);
  await app.transaction((tx) => storeLedger(tx, { distributor, epochId: Number(epochId) }, packed, built));
}

describe("an honest epoch", () => {
  it("of token holders is confirmed after ten checks, and only once", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { distributor } = await withHolders(azara, services);
    await services.publish();
    expect(await statusOf(distributor)).toBe("Proposed");
    const before = await transactionsOf(ATTESTER);
    await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
    const [review] = await services.reviews(distributor);
    expect(review).toMatchObject({ epochId: 1, attempt: 1, verdict: "attested", engineSha256: engine.sha256 });
    expect(review?.checks.map(({ id, passed }) => [id, passed])).toEqual(
      ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9", "A10"].map((id) => [id, true]),
    );
    await services.attest();
    expect(await transactionsOf(ATTESTER)).toBe(before + 1);
    expect(services.alerts).toEqual([]);
  });

  it("with fixed shares is confirmed", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const distributor = await open(azara, services, fixed());
    await chain.wait(PERIOD);
    await services.publish();
    await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
  });

  it("is confirmed for a token as the payout asset, when more money arrives at the wrong moment", async () => {
    const azara = await deployAzara(chain);
    const token = await azara.deployToken("StagingUSD");
    const services = await start(azara, { assets: [token] });
    const policy = fixed({ asset: token });
    await savePolicy(services.app, policy);
    const { address } = await azara.createDistributor({ policyHash: hashPolicy(policy), startAt: await chain.now(), asset: token });
    await azara.mint(token, address, ETHER / 2n);
    await chain.wait(PERIOD);
    const seen = await chain.client.readContract({ abi: distributorAbi, address, functionName: "available" });
    await azara.mint(token, address, ETHER); // after the publisher has looked, and before its proposal
    await forge(azara, services, address, policy, { input: (input) => ({ ...input, pool: seen }) });
    await services.attest();
    expect(await statusOf(address)).toBe("Review");
  });

  it("waits while its ledger is missing, and is confirmed once that is there", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.wait(PERIOD);
    await services.publish();
    const [ledger] = await services.app.select().from(ledgers);
    if (ledger === undefined) throw new Error("no ledger was stored");
    await services.app.delete(ledgers);
    await services.attest();
    expect(await statusOf(distributor)).toBe("Proposed");
    expect(await services.reviews(distributor)).toEqual([]);
    await services.app.insert(ledgers).values(ledger);
    await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
    expect(services.alerts).toEqual([]);
  });

  it("that pays out everything costs no look at what has arrived since", async () => {
    const azara = await deployAzara(chain);
    const asked: unknown[] = [];
    const request = ((call: { method: string; params: [{ topics: unknown[] }] }) => {
      if (call.method === "eth_getLogs") asked.push(...call.params[0].topics.flat());
      return chain.reader.request(call as never);
    }) as PublicClient["request"];
    // Like a public RPC some time after the proposal, which only has the state of its newest blocks.
    const readContract = (async (call: { blockNumber?: bigint }) => {
      if (call.blockNumber !== undefined && call.blockNumber < (await chain.reader.getBlockNumber())) throw new Error("missing trie node");
      return await chain.reader.readContract(call as never);
    }) as PublicClient["readContract"];
    const services = await start(azara, { client: { ...chain.reader, request, readContract } });
    const distributor = await open(azara, services, fixed());
    const [closed] = encodeEventTopics({ abi: distributorAbi, eventName: "EpochClosed" });
    await chain.wait(PERIOD);
    await services.publish();
    await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
    expect(asked).not.toContain(closed);

    await chain.send(7, distributor, "0x", ETHER / 2n); // still below the limit, with what the first epoch gives back
    await chain.wait(PERIOD);
    await services.publish();
    await chain.send(7, distributor, "0x", ETHER / 50n);
    await services.attest();
    expect(await statusOf(distributor, 2n)).toBe("Review");
    expect(asked).toContain(closed);
  });

  it("of another attester, another factory or an unsupported asset is left alone", async () => {
    const azara = await deployAzara(chain);
    const other = await deployAzara(chain);
    const services = await start(azara);
    const strange = await azara.deployToken("StagingUSD");
    const ours = await open(azara, services, fixed());
    await open(other, services, fixed());
    await azara.createDistributor({ policyHash: hashPolicy(fixed({ asset: strange })), startAt: await chain.now(), asset: strange });
    const custom = await open(azara, services, fixed());
    await azara.call(ISSUER, custom, distributorAbi, "scheduleRoles", [chain.address(PUBLISHER), chain.address(6)]);
    await chain.wait(150);
    await azara.call(ISSUER, custom, distributorAbi, "applyRoles");
    expect(await services.attest()).toEqual([ours]);
  });

  it("is confirmed as well when its distributor comes from a factory that was replaced", async () => {
    const [older, azara] = [await deployAzara(chain), await deployAzara(chain)];
    const services = await start(older);
    expect(await services.attest()).toEqual([]);
    await registerFactory({ db: services.app, client: chain.reader, explorer: null }, 46_630, azara.factory);
    await syncDistributors({ db: services.db, client: chain.reader, explorer: null }, { factory: azara.factory, olderFactories: [] }, signal);
    // Nobody can stop the older one from creating more.
    const [late, ours] = [await open(older, services, fixed()), await open(azara, services, fixed())];
    await chain.wait(PERIOD);
    await services.publish();
    await syncDistributors({ db: services.db, client: chain.reader, explorer: null }, { factory: azara.factory, olderFactories: [] }, signal);
    const states = await readStates(services.context);
    expect(states.map(({ address }) => address).sort()).toEqual([late, ours].sort());
    await attestRound(services.context, states, signal);
    expect([await statusOf(late), await statusOf(ours)]).toEqual(["Review", "Review"]);
    const firstCheckOf = async (distributor: Address) => (await services.reviews(distributor))[0]?.checks[0]?.detail;
    expect([await firstCheckOf(late), await firstCheckOf(ours)]).toEqual([older, azara].map(({ factory }) =>
      `The factory ${factory} created this distributor, and it names this attester.`));
    // An empty database knows nothing about the older one, unless somebody tells the service.
    const empty = await start(azara);
    await syncDistributors({ db: empty.db, client: chain.reader, explorer: null }, { factory: azara.factory, olderFactories: [older.factory] }, signal);
    expect((await empty.db.select().from(knownDistributors)).map(({ address }) => address).sort()).toEqual([late, ours].sort());
  });

  it("is confirmed when an old epoch was closed after the publisher had looked", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy, { claimWindow: 60n });
    await chain.wait(PERIOD);
    await services.publish();
    await services.attest();
    await chain.send(7, distributor, "0x", ETHER);
    await chain.wait(PERIOD);
    const seen = await chain.client.readContract({ abi: distributorAbi, address: distributor, functionName: "available" });
    await azara.call(9, distributor, distributorAbi, "close", [1n]);
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, pool: seen }) });
    await services.attest();
    expect(await statusOf(distributor, 2n)).toBe("Review");
    expect(services.alerts).toEqual([]);
  });
});

describe("a round", () => {
  it("asks for a new block for every forty distributors, because an RPC soon forgets the state of an old one", async () => {
    const azara = await deployAzara(chain);
    const getBlock = vi.fn(chain.reader.getBlock);
    const services = await start(azara, { client: { ...chain.reader, getBlock: getBlock as PublicClient["getBlock"] } });
    const ours = await open(azara, services, fixed());
    await services.read();
    const others = Array.from({ length: 80 }, (_, i): Address => `0x${(i + 1).toString(16).padStart(40, "0")}`);
    await services.db.insert(knownDistributors).values(others.map((address) => ({ address, asset: ZERO_ADDRESS, createdBlock: 1n })));
    getBlock.mockClear();
    expect((await readStates(services.context)).map(({ address }) => address)).toEqual([ours]);
    expect(getBlock).toHaveBeenCalledTimes(3);
  });

  it("fails when no distributor could be read, and forgets none of them", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara, { client: { ...chain.reader } });
    const distributor = await open(azara, services, fixed());
    await services.read();
    const noted: Address[][] = [];
    const round = () => runRound(services.context, (states) => noted.push(states.map(({ address }) => address)), signal);
    await round();
    const read = vi.spyOn(services.context.client, "readContract").mockRejectedValue(new Error("the state of that block is gone"));
    await expect(round()).rejects.toThrow("no distributor could be read: the state of that block is gone");
    read.mockRestore();
    await round();
    expect(noted).toEqual([[distributor], [distributor]]);
  });

  it("sends what was decided before, also when no distributor could be read", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara, { client: { ...chain.reader } });
    const { client } = services.context;
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, minAmount: 5n }) });
    await services.read();
    const round = () => runRound(services.context, () => undefined, signal);
    const send = vi.spyOn(client, "call").mockRejectedValue(new Error("the connection broke"));
    await round();
    expect(await statusOf(distributor)).toBe("Proposed");
    send.mockRestore();
    vi.spyOn(client, "readContract").mockRejectedValue(new Error("the state of that block is gone"));
    await round().catch(() => undefined);
    expect(await statusOf(distributor)).toBe("Cancelled");
  });

  it("serves the distributors that it knows while the search for new ones fails", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const distributor = await open(azara, services, fixed());
    await services.read();
    await chain.wait(PERIOD);
    await services.publish();
    // Another factory was named, and the explorer that knows its first block is down.
    services.config.olderFactories = [chain.address(9)];
    const explorer = new Explorer("http://127.0.0.1:1/api");
    await expect(syncDistributors({ db: services.db, client: chain.reader, explorer }, services.config, signal)).rejects.toThrow("fetch failed");
    await runRound(services.context, () => undefined, signal);
    expect(await statusOf(distributor)).toBe("Review");
  });
});

describe("a false proposal", () => {
  /** Proposes, lets the attester look as often as it needs, and returns what failed. */
  async function rejected(services: Services, distributor: Address, looks: 1 | 3): Promise<string[]> {
    await services.attest();
    if (looks === 3) {
      expect(await statusOf(distributor)).toBe("Proposed");
      expect(await services.reviews(distributor)).toMatchObject([{ attempt: 1, verdict: "rechecking" }]);
      expect(services.alerts).toEqual([]);
      for (let i = 0; i < 2; i++) {
        await services.hurry();
        await services.attest();
      }
    }
    expect(await statusOf(distributor)).toBe("Cancelled");
    const [review] = await services.reviews(distributor);
    expect(review).toMatchObject({ verdict: "cancelled", attempt: looks === 3 ? 2 : 1 });
    expect(services.alerts).toEqual(["ATTESTER_REJECTED"]);
    return review?.checks.filter(({ passed }) => !passed).map(({ id }) => id) ?? [];
  }

  it("with another root is cancelled after a second look", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { distributor, policy } = await withHolders(azara, services);
    await forge(azara, services, distributor, policy, { proposal: { root: `0x${"11".repeat(32)}` } });
    expect(await rejected(services, distributor, 3)).toEqual(["A9"]);
  });

  it("has the transfers read again only when they are in doubt", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const forget = vi.spyOn(services.store, "forget");
    const [first, second] = [await withHolders(azara, services), await withHolders(azara, services)];
    await forge(azara, services, first.distributor, first.policy, { proposal: { root: `0x${"11".repeat(32)}` } });
    await forge(azara, services, second.distributor, second.policy, {
      input: (input) => (input.mode === "holders-twab" ? { ...input, opening: input.opening.map((row) => ({ ...row, balance: row.balance * 2n })) } : input),
    });
    await services.attest();
    await services.hurry();
    await services.attest();
    expect(await statusOf(first.distributor)).toBe("Cancelled");
    expect(forget.mock.calls).toEqual([[second.token]]);
    await services.attest();
    expect(await statusOf(second.distributor)).toBe("Cancelled");
  });

  it("with another total is cancelled after a second look", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { distributor, policy } = await withHolders(azara, services);
    await forge(azara, services, distributor, policy, { proposal: { total: ETHER / 2n } });
    expect(await rejected(services, distributor, 3)).toEqual(["A9"]);
  });

  it("computed from invented balances is cancelled after a second look", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { distributor, policy } = await withHolders(azara, services);
    await forge(azara, services, distributor, policy, {
      input: (input) => {
        if (input.mode !== "holders-twab") throw new Error("not about holders");
        return { ...input, opening: input.opening.map((row) => (row.account === chain.address(4) ? { ...row, balance: row.balance * 9n } : row)) };
      },
    });
    expect(await rejected(services, distributor, 3)).toEqual(["A6"]);
    const [review] = await services.reviews(distributor);
    expect(review?.checks.find(({ id }) => id === "A6")?.detail).toMatch(/^Line \d+ of the ledger is "o,/);
  });

  it("that leaves out a holder is cancelled after a second look", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { distributor, policy } = await withHolders(azara, services);
    await forge(azara, services, distributor, policy, {
      input: (input) => {
        if (input.mode !== "holders-twab") throw new Error("not about holders");
        return { ...input, opening: input.opening.filter(({ account }) => account !== chain.address(4)) };
      },
    });
    expect(await rejected(services, distributor, 3)).toEqual(["A6"]);
  });

  it("with other blocks is cancelled after a second look", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, startBlock: input.startBlock - 1n }) });
    expect(await rejected(services, distributor, 3)).toEqual(["A5"]);
  });

  it("for less than every period that is over is cancelled after a second look", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    const periodStart = await nextStartOf(distributor);
    const period = { start: periodStart, end: periodStart + PERIOD };
    await chain.wait(10n * PERIOD);
    const window = await findWindow(new BlockFinder(chain.reader), period, await safeBlock(chain.reader, services.config.safeMode));
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, ...window, periodEnd: period.end }) });
    // It also pays out for one period what belongs to ten.
    expect(await rejected(services, distributor, 3)).toEqual(["A5", "A7"]);
  });

  it("that keeps money back is cancelled after a second look", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, pool: input.pool / 2n }) });
    expect(await rejected(services, distributor, 3)).toEqual(["A8"]);
  });

  it("above the limit is cancelled after a second look", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.send(7, distributor, "0x", 3n * ETHER);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, {});
    expect(await rejected(services, distributor, 3)).toEqual(["A7"]);
  });

  it("whose ledger is about something else is cancelled at once", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, distributor: chain.address(9) }) });
    expect(await rejected(services, distributor, 1)).toEqual(["A3"]);
  });

  it("about another period is cancelled at once, even while the transfers are not read yet", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { distributor, policy } = await withHolders(azara, services);
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, epochId: 2n }) });
    expect(await statusOf(distributor)).toBe("Proposed");
    await syncDistributors({ db: services.db, client: chain.reader, explorer: null }, { factory: azara.factory, olderFactories: [] }, signal);
    await attestRound(services.context, await readStates(services.context), signal);
    expect(await statusOf(distributor)).toBe("Cancelled");
    expect((await services.reviews(distributor))[0]?.checks.filter(({ passed }) => !passed).map(({ id }) => id)).toEqual(["A3"]);
  });

  it("whose ledger follows other rules is cancelled at once", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, minAmount: 5n }) });
    expect(await rejected(services, distributor, 1)).toEqual(["A4"]);
  });

  it.each([
    ["has another hash", (bytes: Uint8Array) => bytes.with(-2, 48)],
    ["is no ledger", () => new TextEncoder().encode("nonsense")],
  ])("whose stored ledger %s is cancelled at once", async (_, stored) => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { stored });
    expect(await rejected(services, distributor, 1)).toEqual(["A2"]);
  });

  it("about a token that changes balances in silence is cancelled after a second look", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const token = await azara.deployToken("SilentToken");
    for (const holder of [4, 5]) await azara.mint(token, chain.address(holder), 1_000n * ETHER);
    const policy = holders(token);
    const distributor = await open(azara, services, policy);
    await azara.call(DEPLOYER, token, parseAbi(["function shave(address account, uint256 amount)"]), "shave", [chain.address(4), 1n]);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, {});
    expect(await rejected(services, distributor, 3)).toEqual(["A10"]);
  });
});

describe("trouble of its own", () => {
  const broken = (change: Partial<PublicClient>): PublicClient => ({ ...chain.reader, ...change });
  const fail = () => Promise.reject(new Error("the connection broke"));

  it("with the RPC leads to no verdict at all", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara, { client: broken({ getBlock: fail }) });
    const distributor = await open(azara, services, fixed());
    await chain.wait(PERIOD);
    await services.publish();
    await expect(services.attest()).rejects.toThrow("the connection broke");
    expect(await statusOf(distributor)).toBe("Proposed");
    expect(await services.reviews(distributor)).toEqual([]);
  });

  it("while it sends does not keep the alarm back", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara, { client: broken({ call: fail }) });
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, minAmount: 5n }) });
    await services.attest();
    expect(await statusOf(distributor)).toBe("Proposed");
    expect(services.alerts).toEqual(["ATTESTER_REJECTED"]);
  });

  it("with a history that begins too late leads to no verdict", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { distributor, token } = await withHolders(azara, services);
    await services.publish();
    await services.read();
    await services.store.sumUp(token, (await services.store.nextBlock(token)) ?? 0n);
    await services.attest();
    expect(await statusOf(distributor)).toBe("Proposed");
    expect(await services.reviews(distributor)).toEqual([]);
    expect(services.alerts).toEqual([]);
  });

  it("with transfers that are not read yet costs no search for the proposal", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { distributor } = await withHolders(azara, services);
    await services.publish();
    const states = await readStates(services.context); // nobody knows the distributor yet
    await syncDistributors({ db: services.db, client: chain.reader, explorer: null }, { factory: azara.factory, olderFactories: [] }, signal);
    const search = vi.spyOn(services.context.finder, "firstAtOrAfter");
    await attestRound(services.context, await readStates(services.context), signal);
    expect(states).toEqual([]);
    expect(search).not.toHaveBeenCalled();
    expect(await services.reviews(distributor)).toEqual([]);
    await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
  });

  it("in the middle of a round lets the next one go on behind it", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    for (let i = 0; i < 3; i++) await open(azara, services, fixed());
    await chain.wait(PERIOD);
    await services.publish();
    const states = await services.read();
    const addresses = states.map(({ address }) => address);
    expect(addresses).toHaveLength(3);
    // Time runs out while the first one is being served.
    const outOfTime = new AbortController();
    const pump = vi.spyOn(services.context.outbox, "pump").mockImplementationOnce(() => Promise.resolve(true)).mockImplementationOnce(() => {
      outOfTime.abort(new Error("out of time"));
      return Promise.resolve(false);
    });
    await attestRound(services.context, states, outOfTime.signal); // not a failure, because it got something done
    expect(pump).toHaveBeenCalledTimes(2);
    pump.mockRestore();
    const order: unknown[] = [];
    vi.spyOn(services.context.engine, "run").mockImplementation((bytes) => {
      order.push(addresses.find((address) => new TextDecoder().decode(bytes).includes(address)));
      return Promise.reject(new Error("busy"));
    });
    await attestRound(services.context, states, signal);
    expect(order).toEqual([addresses[1], addresses[2]]); // the first one is decided already
    vi.restoreAllMocks();
  });

  it("with one wrong answer is over at the second look, from data that is read anew", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { distributor, token } = await withHolders(azara, services);
    await services.publish();
    await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
    await chain.wait(PERIOD);
    await services.attest();
    // As if the RPC had once given wrong amounts.
    await services.db.update(tokenTransfers).set({ amount: 1n }).where(eq(tokenTransfers.token, token));
    await chain.send(7, distributor, "0x", ETHER);
    await services.publish();
    await services.attest();
    expect(await services.reviews(distributor)).toMatchObject([{ verdict: "attested" }, { verdict: "rechecking", attempt: 1 }]);
    await services.hurry();
    await services.attest();
    await services.attest();
    expect(await statusOf(distributor, 2n)).toBe("Review");
    expect(await services.reviews(distributor)).toMatchObject([{ verdict: "attested" }, { verdict: "attested", attempt: 2 }]);
    expect(services.alerts).toEqual([]);
  });

  it("right after a confirmation went out sends nothing twice", async () => {
    const azara = await deployAzara(chain);
    const first = await start(azara, { client: broken({ getTransactionReceipt: fail }) });
    const distributor = await open(azara, first, fixed());
    await chain.wait(PERIOD);
    await first.publish();
    const before = await transactionsOf(ATTESTER);
    await first.attest();
    expect(await first.db.select().from(outboxTxs)).toMatchObject([{ status: "sent" }]);
    const second = await start(azara, { database: first.database });
    await second.attest();
    await second.attest();
    expect(await statusOf(distributor)).toBe("Review");
    expect(await second.db.select().from(outboxTxs)).toMatchObject([{ status: "confirmed" }]);
    expect(await transactionsOf(ATTESTER)).toBe(before + 1);
  });

  it("with a transaction that has no receipt yet makes new proposals wait", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const distributor = await open(azara, services, fixed());
    await chain.wait(PERIOD);
    await services.publish();
    vi.spyOn(services.context.outbox, "pump").mockResolvedValueOnce(false);
    await services.attest();
    expect(await services.reviews(distributor)).toEqual([]);
    await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
  });

  it("before a confirmation was signed makes it look at the epoch again", async () => {
    const azara = await deployAzara(chain);
    const first = await start(azara, { client: broken({ estimateGas: fail }) });
    const distributor = await open(azara, first, fixed());
    await chain.wait(PERIOD);
    await first.publish();
    await first.attest();
    expect(await first.db.select().from(outboxTxs)).toMatchObject([{ status: "queued" }]);
    const [before] = await first.reviews(distributor);
    const second = await start(azara, { database: first.database });
    await second.attest();
    const [after] = await second.reviews(distributor);
    expect(after).toMatchObject({ verdict: "attested", attempt: 1 });
    expect(after?.checkedAt.getTime()).toBeGreaterThan(before?.checkedAt.getTime() ?? Infinity);
    expect(await statusOf(distributor)).toBe("Review");
  });

  it("with lost data makes it recognize what it confirmed", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { distributor } = await withHolders(azara, services);
    await services.publish();
    await services.attest();
    await services.db.delete(reviews);
    await services.db.delete(outboxTxs);
    await services.db.delete(tokenTransfers);
    await services.db.delete(chainCursors);
    await services.attest();
    expect(await services.reviews(distributor)).toMatchObject([{ verdict: "attested" }]);
    expect(services.alerts).toEqual([]);
  });
});

describe("a reorganisation after a confirmation", () => {
  /** An epoch that was confirmed, on a chain that then forgot everything since before its proposal. */
  async function undone() {
    const azara = await deployAzara(chain);
    const services = await start(azara, { patienceMs: 0 });
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.wait(PERIOD);
    const id = await chain.client.snapshot();
    await services.publish();
    await services.attest();
    const honest = await readEpoch(distributor);
    expect(await statusOf(distributor)).toBe("Review");
    await chain.client.revert({ id });
    expect(await statusOf(distributor)).toBe("None");
    return { azara, services, policy, distributor, honest };
  }
  /** Goes on until the epoch is cancelled, or for as many rounds as that could take. */
  const settle = async (services: Services, distributor: Address) => {
    for (let round = 0; round < 6 && (await statusOf(distributor)) !== "Cancelled"; round++) {
      await services.hurry();
      await services.attest();
    }
    return await statusOf(distributor);
  };

  it("does not let the publisher's key bring the epoch back with another root", async () => {
    const { azara, services, policy, distributor, honest } = await undone();
    const root: Hex = `0x${"e7".repeat(32)}`;
    await forge(azara, services, distributor, policy, { proposal: { root } });
    expect(await readEpoch(distributor)).toMatchObject({ root, dataHash: honest.dataHash });
    expect(await settle(services, distributor)).toBe("Cancelled");
    expect(services.alerts).toEqual(["ATTESTER_REJECTED"]);
  });

  it("does not let it bring the epoch back with another total, for which the old confirmation is still valid", async () => {
    const { azara, services, policy, distributor, honest } = await undone();
    await forge(azara, services, distributor, policy, { proposal: { total: honest.total / 2n } });
    await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
    expect(await settle(services, distributor)).toBe("Cancelled");
    expect(services.alerts).toEqual(["UNEXPECTED_ATTESTATION"]);
  });

  it("confirms the same proposal once more when it comes back later", async () => {
    const { azara, services, policy, distributor, honest } = await undone();
    await chain.wait(30);
    await forge(azara, services, distributor, policy, {});
    const again = await readEpoch(distributor);
    expect(again).toMatchObject({ root: honest.root, dataHash: honest.dataHash, total: honest.total });
    expect(again.proposedAt).not.toBe(honest.proposedAt);
    expect(await settle(services, distributor)).toBe("Review");
    expect(await services.reviews(distributor)).toMatchObject([{ verdict: "attested" }]);
    expect(services.alerts).toEqual([]);
  });
});

describe("somebody who can write into its database", () => {
  it("cannot make it confirm a false proposal, neither with a verdict nor with a transaction", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, minAmount: 5n }) });
    const last = (await services.read())[0]?.last ?? null;
    if (last === null) throw new Error("there is no proposal");
    const { id, root, dataHash } = last;
    await services.db.insert(reviews).values({
      distributor, epochId: Number(id), dataHash, proposal: nameOf(last), attempt: 1, verdict: "attested", checks: [], engineSha256: engine.sha256,
    });
    await services.db.insert(outboxTxs).values({
      sender: chain.address(ATTESTER), purpose: `attest:${distributor}:${id}:${dataHash}`, toAddress: distributor, value: 0n, status: "queued",
      data: encodeFunctionData({ abi: distributorAbi, functionName: "attest", args: [id, root, dataHash] }),
    });
    await services.attest();
    expect(await statusOf(distributor)).toBe("Cancelled");
    expect(services.alerts).toEqual(["ATTESTER_REJECTED"]);
    const sent = await services.db.select({ purpose: outboxTxs.purpose, status: outboxTxs.status, txHash: outboxTxs.txHash }).from(outboxTxs);
    expect(sent.find(({ purpose }) => purpose.startsWith("attest:"))).toMatchObject({ status: "failed", txHash: null });
    expect(sent.find(({ purpose }) => purpose.startsWith("cancel:"))).toMatchObject({ status: "confirmed" });
  });

  it("cannot make its key pay anybody", () => {
    const [to, data] = [chain.address(9), "0x"] as const;
    const context = { decided: new Map([[to, data]]) };
    expect(refuse(context, { to, data, value: 0n })).toBeNull();
    expect(refuse(context, { to, data, value: 1n })).not.toBeNull();
    expect(refuse(context, { to: chain.address(8), data, value: 0n })).not.toBeNull();
    expect(refuse(context, { to: null, data, value: 0n })).not.toBeNull();
  });
});

describe("a confirmation that it did not make", () => {
  /** An epoch that breaks its own rules, and the last block before its proposal. */
  async function falselyProposed(azara: Azara, services: Services) {
    const policy = fixed();
    const distributor = await open(azara, services, policy, { reviewPeriod: 4_000n });
    await chain.wait(PERIOD);
    const before = await chain.client.getBlockNumber();
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, minAmount: 5n }) });
    return { distributor, before };
  }
  /** The same, confirmed by somebody with both keys. */
  async function falselyConfirmed(azara: Azara, services: Services) {
    const proposed = await falselyProposed(azara, services);
    await azara.attest(proposed.distributor, 1n, await readEpoch(proposed.distributor));
    return proposed;
  }
  const sentBy = ({ db }: Services) => db.select({ status: outboxTxs.status, error: outboxTxs.error }).from(outboxTxs);
  const setBaseFee = async (baseFeePerGas: bigint) => {
    await chain.client.setNextBlockBaseFeePerGas({ baseFeePerGas });
    await chain.client.mine({ blocks: 1 });
  };
  /** Makes every transaction cost more than it may, and returns what undoes that. */
  const makeGasExpensive = async () => {
    await setBaseFee(10n ** 14n);
    return () => setBaseFee(10n ** 9n);
  };
  /** Takes what the attester pays its transactions with, and returns what gives it back. */
  const emptyWallet = async () => {
    const address = chain.address(ATTESTER);
    const value = await chain.client.getBalance({ address });
    await chain.client.setBalance({ address, value: 0n });
    return () => chain.client.setBalance({ address, value });
  };

  it("with its own key is reported and cancelled", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, pool: input.pool / 2n, minAmount: 5n }) });
    await azara.attest(distributor, 1n, await readEpoch(distributor));
    await services.attest();
    expect(await statusOf(distributor)).toBe("Cancelled");
    expect(services.alerts).toEqual(["UNEXPECTED_ATTESTATION"]);
  });

  it.each<[string, (services: Services) => (() => unknown) | Promise<() => unknown>]>([
    ["the database refuses the verdict", ({ db }) => {
      const refused = vi.spyOn(db, "transaction").mockRejectedValue(new Error("No space left on device"));
      return () => {
        refused.mockRestore();
      };
    }],
    ["the RPC does not answer", ({ context: { client } }) => {
      const broken = vi.spyOn(client, "call").mockRejectedValue(new Error("the connection broke"));
      return () => {
        broken.mockRestore();
      };
    }],
    ["the fee is above the limit", makeGasExpensive],
    ["the wallet is empty", emptyWallet],
  ])("is cancelled at last when %s for some rounds", async (_, begin) => {
    const azara = await deployAzara(chain);
    const services = await start(azara, { client: { ...chain.reader } });
    const { distributor } = await falselyConfirmed(azara, services);
    const states = await services.read();
    const end = await begin(services);
    try {
      for (let round = 0; round < 2; round++) await attestRound(services.context, states, signal).catch(() => undefined);
      expect(await statusOf(distributor)).toBe("Review");
    } finally {
      await end();
    }
    await services.attest();
    expect(await statusOf(distributor)).toBe("Cancelled");
    expect(new Set(services.alerts)).toEqual(new Set(["UNEXPECTED_ATTESTATION"]));
    await services.attest();
    expect(await services.reviews(distributor)).toMatchObject([{ verdict: "cancelled" }]);
    expect(await sentBy(services)).toEqual([{ status: "confirmed", error: null }]);
  });

  it("is cancelled in the next round when a server of the RPC was behind, so that the transaction failed", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara, { client: { ...chain.reader } });
    const { distributor, before } = await falselyConfirmed(azara, services);
    vi.spyOn(services.context.client, "call").mockImplementationOnce(({ data, account }) =>
      chain.reader.call({ to: distributor, data, account, blockNumber: before }));
    await services.attest();
    expect(await sentBy(services)).toEqual([{ status: "failed", error: "WrongStatus" }]);
    expect(await statusOf(distributor)).toBe("Review");
    await services.attest();
    expect(await statusOf(distributor)).toBe("Cancelled");
  });

  it("is checked once more by the next process, before that one signs a cancellation that this one has not sent", async () => {
    const azara = await deployAzara(chain);
    const first = await start(azara, { client: { ...chain.reader, estimateGas: () => Promise.reject(new Error("the connection broke")) } });
    const { distributor } = await falselyConfirmed(azara, first);
    await first.attest();
    expect(await sentBy(first)).toEqual([{ status: "queued", error: null }]);
    const [before] = await first.reviews(distributor);
    const second = await start(azara, { database: first.database });
    await second.attest();
    const [after] = await second.reviews(distributor);
    expect(after).toMatchObject({ verdict: "cancelled" });
    expect(after?.checkedAt.getTime()).toBeGreaterThan(before?.checkedAt.getTime() ?? Infinity);
    expect(await statusOf(distributor)).toBe("Cancelled");
  });

  it("is reported while another transaction is stuck, and cancelled once that is over", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara, { patienceMs: 0 });
    await open(azara, services, fixed());
    await chain.wait(PERIOD);
    await services.publish();
    const end = await emptyWallet();
    let distributor: Address;
    try {
      await services.attest();
      expect(await sentBy(services)).toEqual([{ status: "sent", error: null }]);
      await chain.client.setBalance({ address: chain.address(ATTESTER), value: ETHER }); // the thief pays for his own
      ({ distributor } = await falselyConfirmed(azara, services));
      await chain.client.setBalance({ address: chain.address(ATTESTER), value: 0n });
      await services.attest();
      expect(services.alerts).toEqual(["UNEXPECTED_ATTESTATION"]);
    } finally {
      await end();
    }
    await services.attest();
    await services.attest();
    expect(await statusOf(distributor)).toBe("Cancelled");
  });

  it("is reported as well when this service had rejected the epoch, but could not cancel it yet", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { distributor } = await falselyProposed(azara, services);
    const end = await makeGasExpensive();
    try {
      await services.attest();
      expect(services.alerts).toEqual(["ATTESTER_REJECTED"]);
      await azara.attest(distributor, 1n, await readEpoch(distributor));
      await services.attest();
      expect(await statusOf(distributor)).toBe("Review");
      expect(services.alerts).toEqual(["ATTESTER_REJECTED", "UNEXPECTED_ATTESTATION"]);
    } finally {
      await end();
    }
    await services.attest();
    expect(await statusOf(distributor)).toBe("Cancelled");
  });

  it("raises another alarm when nothing could stop it before people can claim", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const alert = vi.spyOn(services.context, "alert");
    const { distributor } = await falselyConfirmed(azara, services);
    const end = await makeGasExpensive();
    try {
      await services.attest();
      await chain.wait(4_000);
      for (let round = 0; round < 2; round++) await services.attest();
      expect(await statusOf(distributor)).toBe("Open");
    } finally {
      await end();
    }
    const said = `epoch 1 of ${distributor} was confirmed with our key, but not by us`;
    expect(alert.mock.calls.map(([, message]) => message)).toEqual([said, `${said}, and people can claim from it`]);
  });

  it("gets a second look when something is only in doubt, because the RPC may be wrong", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy, { reviewPeriod: 4_000n });
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { proposal: { root: `0x${"11".repeat(32)}` } });
    await azara.attest(distributor, 1n, await readEpoch(distributor));
    await services.attest();
    expect(services.alerts).toEqual([]);
    expect(await services.reviews(distributor)).toMatchObject([{ attempt: 1, verdict: "rechecking" }]);
    await services.hurry();
    await services.attest();
    expect(services.alerts).toEqual(["UNEXPECTED_ATTESTATION"]);
    expect(await services.reviews(distributor)).toMatchObject([{ attempt: 2, verdict: "cancelled" }]);
    expect(await statusOf(distributor)).toBe("Cancelled");
  });

  it("does not wait for a ledger that nobody has until people can claim", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy, { reviewPeriod: 4_000n });
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { stored: () => null });
    await azara.attest(distributor, 1n, await readEpoch(distributor));
    await services.attest();
    await services.attest();
    expect(services.alerts).toEqual([]);
    expect(await statusOf(distributor)).toBe("Review");
    await chain.wait(3_100); // a quarter of the review period is left
    await services.attest();
    expect(services.alerts).toEqual(["UNEXPECTED_ATTESTATION"]);
    expect((await services.reviews(distributor))[0]?.checks).toMatchObject([{ id: "A2", passed: false, detail: expect.stringContaining("no time left") as string }]);
    expect(await statusOf(distributor)).toBe("Cancelled");
  });

  it("raises the alarm as well when the issuer was faster, and sends nothing", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, minAmount: 5n }) });
    await azara.attest(distributor, 1n, await readEpoch(distributor));
    await azara.call(ISSUER, distributor, distributorAbi, "cancel", [1n]);
    await services.attest();
    expect(services.alerts).toEqual(["UNEXPECTED_ATTESTATION"]);
    expect(await services.db.select().from(outboxTxs)).toEqual([]);
  });

  it("is cancelled as well when a reorganisation takes back that the issuer was faster", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { distributor } = await falselyConfirmed(azara, services);
    const id = await chain.client.snapshot();
    await azara.call(ISSUER, distributor, distributorAbi, "cancel", [1n]);
    await services.attest();
    expect(await sentBy(services)).toEqual([]);
    await chain.client.revert({ id });
    expect(await statusOf(distributor)).toBe("Review");
    await services.attest();
    expect(await statusOf(distributor)).toBe("Cancelled");
  });

  it("is cancelled before people can claim, also when somebody else became the publisher right after it", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const alert = vi.spyOn(services.context, "alert");
    const { distributor } = await falselyConfirmed(azara, services);
    // The operators have changed, so another attester could have confirmed it. This one can't be sure.
    await azara.call(ISSUER, distributor, distributorAbi, "scheduleRoles", [chain.address(6), chain.address(ATTESTER)]);
    await chain.wait(125);
    await azara.call(6, distributor, distributorAbi, "applyRoles");
    for (let round = 0; round < 2; round++) await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
    expect(services.alerts).toEqual([]);
    await chain.wait(3_000);
    await services.attest();
    expect(await statusOf(distributor)).toBe("Cancelled");
    expect(alert.mock.calls.map(([code, message]) => [code, message])).toEqual([
      ["UNEXPECTED_ATTESTATION", `epoch 1 of ${distributor} was confirmed by another attester or with our key, but not by us`],
    ]);
  });

  it("says nothing about one that another attester made before this one", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const policy = fixed();
    const distributor = await open(azara, services, policy, { reviewPeriod: 4_000n });
    const changeAttester = async (attester: Address) => {
      await azara.call(ISSUER, distributor, distributorAbi, "scheduleRoles", [chain.address(PUBLISHER), attester]);
      await chain.wait(125);
      await azara.call(ISSUER, distributor, distributorAbi, "applyRoles");
      return await services.attest();
    };
    expect(await services.attest()).toEqual([distributor]);
    expect(await changeAttester(chain.address(6))).toEqual([]);
    await chain.wait(PERIOD);
    await forge(azara, services, distributor, policy, { input: (input) => ({ ...input, minAmount: 5n }) });
    const { root, dataHash } = await readEpoch(distributor);
    await azara.call(6, distributor, distributorAbi, "attest", [1n, root, dataHash]);
    expect(await changeAttester(chain.address(ATTESTER))).toEqual([distributor]);
    expect(await statusOf(distributor)).toBe("Review");
    expect(await services.reviews(distributor)).toEqual([]);
    expect(services.alerts).toEqual([]);

    // Also when its own records of that are lost, because the chain still knows it.
    const lose = async () => {
      await services.db.update(knownDistributors).set({ oursSince: 0n });
      await services.hurry();
      await services.attest();
    };
    await lose();
    expect(await statusOf(distributor)).toBe("Review");
    expect(services.alerts).toEqual([]);
    // Until it is too late to look, because then nobody could stop a false one any more.
    await chain.wait(3_100);
    await lose();
    expect(await statusOf(distributor)).toBe("Cancelled");
    expect(services.alerts).toEqual(["UNEXPECTED_ATTESTATION"]);
  });
});

describe("an epoch that covers less than every period that is over", () => {
  /** A holder who trades in each of two periods. */
  async function twoPeriods(azara: Azara, services: Services, change: Partial<HoldersPolicy> = {}) {
    const token = await azara.deployToken("StagingToken");
    await azara.mint(token, chain.address(4), 1_000n);
    await chain.wait(5);
    const policy = holders(token, change);
    const distributor = await open(azara, services, policy);
    for (let i = 0; i < 2; i++) {
      for (const holder of [5, 6]) await azara.transfer(4, token, chain.address(holder), 100n);
      await chain.wait(PERIOD);
    }
    return { token, policy, distributor };
  }

  it("is confirmed when more would not fit into its ledger, now and long after the period", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara, { maxTransfers: 2 });
    const { distributor } = await twoPeriods(azara, services);
    await services.publish();
    const { total } = await readEpoch(distributor);
    expect(total).toBeLessThanOrEqual(ETHER / 2n);
    expect(total).toBeGreaterThan(ETHER / 2n - 5n);
    await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
    await chain.wait(10n * PERIOD);
    await services.publish();
    await services.attest();
    // The remaining period, together with ten quiet ones.
    expect(await statusOf(distributor, 2n)).toBe("Review");
    expect(await readEpoch(distributor, 2n)).toMatchObject({ periodEnd: (await readEpoch(distributor)).periodEnd + 11n * PERIOD });
    expect(services.alerts).toEqual([]);
  });

  it("is confirmed below the minimum only when waiting for more would not help", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara, { maxTransfers: 2 });
    const poor = { minPool: String(2n * ETHER) };
    const { distributor } = await twoPeriods(azara, services, poor);
    await services.publish();
    expect((await readEpoch(distributor)).total).toBeLessThanOrEqual(ETHER / 2n);
    await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
    expect(services.alerts).toEqual([]);

    // Everything fits here, so the publisher has to wait until there is enough.
    services.config.maxTransfers = 4;
    const other = await twoPeriods(azara, services, poor);
    await services.publish();
    expect(await statusOf(other.distributor)).toBe("None");
    await forge(azara, services, other.distributor, other.policy, {});
    await services.attest();
    expect(await statusOf(other.distributor)).toBe("Cancelled");
    expect((await services.reviews(other.distributor))[0]?.checks.filter(({ passed }) => !passed).map(({ id }) => id)).toEqual(["A4"]);
  });

  it("is confirmed below the minimum when it is the last one before new rules", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const minPool = String(2n * ETHER);
    const distributor = await open(azara, services, fixed({ minPool }));
    const lower = fixed({ minPool: "0" });
    await savePolicy(services.app, lower);
    await azara.call(ISSUER, distributor, distributorAbi, "schedulePolicy", [hashPolicy(lower)]);
    await chain.wait(PERIOD);
    await services.publish();
    await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
    expect(await readEpoch(distributor)).toMatchObject({ policyHash: hashPolicy(fixed({ minPool })) });
    // From now on the new ones count.
    await chain.send(7, distributor, "0x", ETHER);
    await chain.wait(PERIOD);
    await services.publish();
    await services.attest();
    expect(await statusOf(distributor, 2n)).toBe("Review");
    expect(await readEpoch(distributor, 2n)).toMatchObject({ policyHash: hashPolicy(lower) });
    expect(services.alerts).toEqual([]);
  });

  it("is rejected when more would fit, or when it pays more than its part", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara, { maxTransfers: 2 });
    const cut = async (pool: (whole: bigint) => bigint) => {
      const { distributor, policy } = await twoPeriods(azara, services);
      await chain.wait(8n * PERIOD); // so that nobody can say the second period was not over yet
      const periodStart = await nextStartOf(distributor);
      const period = { start: periodStart, end: periodStart + PERIOD };
      await services.index();
      const window = await findWindow(new BlockFinder(chain.reader), period, await safeBlock(chain.reader, services.config.safeMode));
      await forge(azara, services, distributor, policy, {
        input: (input) => {
          if (input.mode !== "holders-twab") throw new Error("not about holders");
          const transfers = input.transfers.filter(({ block }) => block < window.endBlock);
          return { ...input, ...window, periodEnd: period.end, transfers, pool: pool(input.pool) };
        },
      });
      for (let i = 0; i < 3; i++) {
        await services.attest();
        await services.hurry();
      }
      const review = (await services.reviews(distributor)).at(-1);
      return review?.checks.filter(({ passed }) => !passed).map(({ id }) => id);
    };
    expect(await cut((whole) => whole / 10n)).toEqual([]);
    expect(await cut((whole) => whole)).toEqual(["A7"]);
    expect(await cut((whole) => whole / 20n)).toEqual(["A8"]);
    services.config.maxTransfers = 4;
    expect(await cut((whole) => whole / 10n)).toEqual(["A5", "A8"]);
  });
});

describe("the transfers of a token", () => {
  /** An RPC like the one of mainnet, which soon forgets the state of a block. */
  const forgetful = (): PublicClient => ({ ...chain.reader, getCode: () => Promise.reject(new Error("missing trie node")) });

  /** An epoch that is right and about to get its second look, because the indexer leaves out the first mint, so nothing adds up. */
  async function misled(azara: Azara) {
    const services = await start(azara, { client: forgetful() });
    const { distributor, token } = await withHolders(azara, services);
    await services.publish();
    const { stream, firstTransfer } = chainCursors;
    await services.app.update(chainCursors).set({ firstTransfer: sql`${firstTransfer} + 1` }).where(eq(stream, `token:${token}`));
    await services.attest();
    expect(await services.reviews(distributor)).toMatchObject([{ attempt: 1, verdict: "rechecking" }]);
    await services.hurry();
    return { services, distributor };
  }

  it("are deleted a week after the last policy that named it, and not before", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara);
    const { token } = await withHolders(azara, services);
    const states = await services.read();
    const safe = await safeBlock(chain.reader, services.config.safeMode);
    await tidyUp(services.follow, [], safe);
    expect(await services.store.count(token)).toBeGreaterThan(0);
    await services.db.update(chainCursors).set({ updatedAt: new Date(Date.now() - 8 * 86_400_000) });
    await tidyUp(services.follow, states, safe);
    expect(await services.store.count(token)).toBeGreaterThan(0);
    await tidyUp(services.follow, [], safe);
    expect(await services.store.count(token)).toBe(0);
  });

  it("are read from where the indexer found the first one, unless they turned out wrong", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara, { client: forgetful() });
    const { distributor, token } = await withHolders(azara, services);
    const startOf = async () => (await services.db.select().from(chainCursors).where(eq(chainCursors.stream, `token:${token}`)))[0]?.startBlock;
    await services.read();
    expect(await startOf()).toBeUndefined(); // the indexer has not looked yet
    await services.publish();
    await services.read();
    const first = await startOf();
    const [mint] = await chain.reader.getContractEvents({ address: token, abi: erc20Abi, eventName: "Transfer", fromBlock: 0n });
    expect(first).toBe(mint?.blockNumber);

    // The indexer leaves out the first mint, so nothing adds up. The second look asks nobody.
    await services.store.forget(token);
    await services.app.update(chainCursors).set({ firstTransfer: (first ?? 0n) + 1n }).where(eq(chainCursors.stream, `token:${token}`));
    await services.attest();
    expect(await startOf()).toBe((first ?? 0n) + 1n);
    expect(await services.reviews(distributor)).toMatchObject([{ attempt: 1, verdict: "rechecking" }]);
    await services.hurry();
    await services.attest();
    await services.attest();
    expect(await startOf()).toBe(0n);
    expect(await statusOf(distributor)).toBe("Review");
    expect(services.alerts).toEqual([]);
  });

  it("wait ten minutes for the indexer before they are read from the first block, each time that they are needed anew", async () => {
    const azara = await deployAzara(chain);
    const services = await start(azara, { client: forgetful() });
    const { token } = await withHolders(azara, services);
    const isRead = async () => (await services.store.nextBlock(token)) !== null;
    const clock = vi.spyOn(Date, "now");
    onTestFinished(() => {
      clock.mockRestore();
    });
    const wait = () => clock.mockReturnValue(Date.now() + 11 * 60_000);
    await services.read();
    expect(await isRead()).toBe(false);
    wait();
    await services.read();
    expect(await isRead()).toBe(true);

    await services.store.forget(token); // as after a week in which no policy named it
    await services.read();
    expect(await isRead()).toBe(false);
    // The only policy that names it goes before the time is over, and another one comes later.
    await tidyUp(services.follow, [], await safeBlock(chain.reader, services.config.safeMode));
    wait();
    await services.read();
    expect(await isRead()).toBe(false);
  });

  it("are read from the first block for a second look, also when the database fails right then", async () => {
    const { services, distributor } = await misled(await deployAzara(chain));
    vi.spyOn(services.store, "start").mockRejectedValueOnce(new Error("the connection broke"));
    for (let round = 0; round < 3; round++) await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
    expect(services.alerts).toEqual([]);
  });

  it("are read from the first block for a second look, also when another start is stored right then", async () => {
    const { services, distributor } = await misled(await deployAzara(chain));
    const other = createTransferStore(services.db);
    vi.spyOn(services.store, "start").mockImplementationOnce(async (token, block) => {
      await other.start(token, await chain.client.getBlockNumber());
      await other.start(token, block);
    });
    for (let round = 0; round < 3; round++) await services.attest();
    expect(await statusOf(distributor)).toBe("Review");
    expect(services.alerts).toEqual([]);
  });

  it("are read from the first block for a second look, also when the service starts again right then", async () => {
    const azara = await deployAzara(chain);
    const { services, distributor } = await misled(azara);
    await services.attest();
    const next = await start(azara, { database: services.database, client: forgetful() });
    for (let round = 0; round < 2; round++) await next.attest();
    expect(await statusOf(distributor)).toBe("Review");
    expect(next.alerts).toEqual([]);
  });
});
