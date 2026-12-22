// Azara for tests: contracts on a private chain, a database that the indexer fills, and the API
// on top. No service runs by itself, so every test decides what has happened so far.
import { gzipSync } from "node:zlib";
import { safeBlock } from "@azara/chain/blocks";
import type { ChainConfig } from "@azara/chain/config";
import { deployAzara, ISSUER } from "@azara/chain/testing/azara";
import type { NewDistributor } from "@azara/chain/testing/azara";
import type { TestChain } from "@azara/chain/testing/anvil";
import { chunk, createTransferStore } from "@azara/db";
import { ledgers, payouts, policies } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import { canonicalizePolicy, hashPolicy, proofAt, writeResult, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, EpochResult, FixedPolicy, HoldersPolicy, Policy } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { errorResponse } from "@azara/protocol/api";
import type { ErrorResponse } from "@azara/protocol/api";
import { createLogger } from "@azara/shared";
import { createPublicClient, custom } from "viem";
import type { PublicClient } from "viem";
import { robinhoodTestnet } from "viem/chains";
import { expect, inject } from "vitest";
import type { z } from "zod";
import { syncContracts } from "../../../indexer/src/contracts.ts";
import { registerFactory } from "../../../indexer/src/factory.ts";
import { syncTokens } from "../../../indexer/src/token.ts";
import { createApp } from "../app.ts";
import type { ApiContext, App } from "../context.ts";

export const ETHER = 10n ** 18n;
export const PERIOD = 3_600n;
export const COMMIT = "0123456789abcdef0123456789abcdef01234567";
export const WEB_ORIGIN = "https://azara.example";

const log = createLogger("api", "test", "0000000");
log.level = "silent";

/** An RPC of which every request goes through `request`, or that fails when there is none. */
export function rpc(request: (method: string, params: unknown) => Promise<unknown> = () => Promise.reject(new Error("the RPC is down"))): PublicClient {
  return createPublicClient({
    batch: { multicall: true }, cacheTime: 0, chain: robinhoodTestnet,
    transport: custom({ request: ({ method, params }: { method: string; params: unknown }) => request(method, params) }, { retryCount: 0 }),
  });
}

export const fixed = (change: Partial<FixedPolicy> = {}): FixedPolicy => ({
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "fixed-split",
  shares: shares([1, 2, 3, 4, 5]), periodSeconds: String(PERIOD), minPool: "1000", minAmount: "0", ...change,
});

export const holders = (token: Address, change: Partial<HoldersPolicy> = {}): HoldersPolicy => ({
  version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, mode: "holders-twab", token, exclude: [],
  periodSeconds: String(PERIOD), minPool: "1000", minAmount: "0", ...change,
});

/** Shares for the addresses 0x…01, 0x…02 and so on. */
export const shares = (sizes: readonly number[]): FixedPolicy["shares"] =>
  sizes.map((share, i) => ({ account: `0x${(i + 1).toString(16).padStart(40, "0")}`, share: String(share) }));

export type World = Awaited<ReturnType<typeof createWorld>>;
type NewEpoch = { id: number; start: bigint; end?: bigint; pool: bigint };

export async function createWorld(chain: TestChain, change: Partial<Omit<ApiContext, "config">> & { config?: Partial<ChainConfig> } = {}) {
  const database = await createTestDatabase(inject("postgresPort"));
  const { db } = database.app;
  const azara = await deployAzara(chain);
  const usd = await azara.deployToken("StagingUSD");
  const config: ChainConfig = {
    appEnv: "rehearsal", chainId: 46_630, factory: azara.factory, allowedPeriods: [60n, PERIOD],
    safeMode: { kind: "age", seconds: 0n }, explorerUrl: null, explorerApiUrl: null, requestsPerSecond: 1_000,
    assets: [
      { address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18, maxPool: 2n * ETHER },
      { address: usd, symbol: "StagingUSD", name: "Staging USD", decimals: 6, maxPool: 5_000_000_000n },
    ],
    ...change.config,
  };
  const context: ApiContext = {
    db, client: chain.reader, strangers: chain.reader, explorer: null, log, commit: COMMIT, webOrigin: WEB_ORIGIN, hidden: [], peerSecret: null,
    ...change, config,
  };
  const store = createTransferStore(db);
  const { signal } = new AbortController();
  let isRegistered = false;

  /** The publisher's part, as docs/06 section 5 describes it: stores a ledger with its payouts and proposes it. */
  async function propose(distributor: Address, policy: FixedPolicy, { id, start, end = start + PERIOD, pool }: NewEpoch) {
    const result = await azara.propose(distributor, {
      epochId: BigInt(id), policyHash: hashPolicy(policy), periodStart: start, periodEnd: end, pool,
      shares: policy.shares.map(({ account, share }) => ({ account, share: BigInt(share) })),
    });
    const { dataHash, ledger, tree } = result;
    await db.transaction(async (tx) => {
      await tx.insert(ledgers).values({
        dataHash, bodyGzip: gzipSync(ledger), rawBytes: ledger.length, resultGzip: gzipSync(writeResult(result)), tree: tree.nodes,
      });
      const rows = result.payouts.map((payout) => ({ distributor, epochId: id, dataHash, ...payout }));
      for (const part of chunk(rows)) await tx.insert(payouts).values(part);
    });
    return result;
  }

  return {
    azara, config, context, database, db, usd,
    app: createApp(context),
    /** Another process with the same database, for example one whose RPC is down. */
    another: (other: Partial<ApiContext>) => createApp({ ...context, ...other }),

    /** The indexer's part: everything that happened on chain is in the database afterwards. */
    async index() {
      if (!isRegistered) await registerFactory({ db, client: chain.reader, explorer: null }, config.chainId, config.factory);
      isRegistered = true;
      await syncContracts({ db, client: chain.reader, config, signal });
      await syncTokens({ db, client: chain.reader, explorer: null, log, signal }, store, await safeBlock(chain.reader, config.safeMode));
    },

    /** A distributor whose first period starts now, with money in it. */
    async open(policy: Policy, options: Partial<NewDistributor> & { fund?: bigint; isUnknown?: boolean } = {}) {
      const { fund = ETHER, isUnknown = false, ...rest } = options;
      if (!isUnknown) {
        await db.insert(policies).values({ hash: hashPolicy(policy), body: policy, canonical: canonicalizePolicy(policy) }).onConflictDoNothing();
      }
      const startAt = await chain.now();
      const created = await azara.createDistributor({ policyHash: hashPolicy(policy), asset: policy.asset, startAt, owner: ISSUER, ...rest });
      if (fund > 0n && policy.asset === ZERO_ADDRESS) await chain.send(7, created.address, "0x", fund);
      if (fund > 0n && policy.asset === usd) await azara.mint(usd, created.address, fund);
      return { ...created, startAt };
    },

    propose,

    /** Proposes an epoch, confirms it and waits until it can be claimed. */
    async payOut(distributor: Address, policy: FixedPolicy, epoch: NewEpoch) {
      const result = await propose(distributor, policy, epoch);
      await azara.attest(distributor, BigInt(epoch.id), result);
      await chain.wait(15);
      return result;
    },

    /** Somebody claims for `account`. Returns the amount. */
    async claim(distributor: Address, id: number, { tree, payouts: owed }: EpochResult, account: Address): Promise<bigint> {
      const payout = owed.find((one) => one.account === account);
      if (payout === undefined) throw new Error(`epoch ${id} has nothing for ${account}`);
      await azara.call(9, distributor, distributorAbi, "claim", [BigInt(id), account, payout.amount, proofAt(tree, payout.treeIndex)]);
      return payout.amount;
    },
  };
}

let visitors = 0;

/** Every request comes from another address, so that no test runs into the rate limit by accident. */
export function send(app: App, path: string, init: RequestInit = {}): Promise<Response> {
  visitors += 1;
  const headers = new Headers(init.headers);
  headers.set("X-Real-IP", `10.${(visitors >> 16) & 255}.${(visitors >> 8) & 255}.${visitors & 255}`);
  return Promise.resolve(app.request(path, { ...init, headers }));
}

export const post = (app: App, path: string, body: unknown): Promise<Response> =>
  send(app, path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** The body of a good answer. Fails when it is anything else than what `schema` describes, also when there is more in it. */
export async function read<T>(schema: z.ZodType<T>, answer: Response | Promise<Response>): Promise<T> {
  const response = await answer;
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  const parsed = schema.parse(body);
  expect(body).toEqual(parsed);
  return parsed;
}

export const get = <T>(app: App, schema: z.ZodType<T>, path: string): Promise<T> => read(schema, send(app, path));

/** The items of a whole list, page by page. `path` has to have a query. */
export async function getPages<Item>(app: App, schema: z.ZodType<{ items: Item[]; nextCursor: string | null }>, path: string): Promise<Item[][]> {
  const pages: Item[][] = [];
  let cursor: string | null = null;
  do {
    const next: { items: Item[]; nextCursor: string | null } = await get(app, schema, cursor === null ? path : `${path}&cursor=${cursor}`);
    pages.push(next.items);
    cursor = next.nextCursor;
  } while (cursor !== null);
  return pages;
}

/** The status and the error of an answer that is no good one. */
export async function readError(answer: Response | Promise<Response>): Promise<{ status: number } & ErrorResponse["error"]> {
  const response = await answer;
  const { error } = errorResponse.parse(await response.json());
  expect(response.headers.get("X-Request-Id")).toBe(error.requestId);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return { status: response.status, ...error };
}
