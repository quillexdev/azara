import { DEPLOYER } from "@azara/chain/testing/azara";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import type { Explorer, Holder } from "@azara/chain/explorer";
import { tokens } from "@azara/db/schema";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { preflightResponse } from "@azara/protocol/api";
import { encodeEventTopics, erc20Abi, numberToHex, pad } from "viem";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiContext, App } from "./context.ts";
import { createWorld, get, readError, rpc, send } from "./testing/world.ts";
import type { World } from "./testing/world.ts";

const DEAD: Address = "0x000000000000000000000000000000000000dead";
const DAY = 86_400;

let chain: TestChain;
let world: World;
let token: Address;
/** Two contracts that hold tokens. Nothing has moved those of the second one for days. */
let pool: Address;
let vault: Address;
/** The block in which that happened. */
let longAgo: bigint;

beforeAll(async () => {
  chain = await startChain();
  world = await createWorld(chain);
  const { azara } = world;
  pool = azara.factory;
  token = await azara.deployToken("StagingToken");
  await azara.mint(token, chain.address(DEPLOYER), 1_000_000n);
  vault = await azara.deployToken("StagingUSD");
  await azara.transfer(DEPLOYER, token, vault, 20_000n);
  longAgo = await chain.client.getBlockNumber();
  await chain.wait(2 * DAY);
  await azara.transfer(DEPLOYER, token, pool, 400_000n);
  await azara.transfer(DEPLOYER, token, DEAD, 250_001n);
  await azara.transfer(DEPLOYER, token, chain.address(5), 300_000n);
});
afterAll(async () => {
  await world.database.drop();
  chain.stop();
});
beforeEach(async () => {
  await world.db.delete(tokens);
});

/** Every new app starts with nothing remembered. */
const fresh = (change: Partial<ApiContext> = {}) => world.another(change);
const inspect = (app: App, address: Address) => get(app, preflightResponse, `/v1/tokens/${address}/preflight`);

/** The chain through a function that sees, and can change, every answer. */
const through = (change: (method: string, params: unknown, answer: () => Promise<unknown>) => Promise<unknown>) =>
  rpc((method, params) => change(method, params, () => chain.client.request({ method, params } as never)));

const [TRANSFER] = encodeEventTopics({ abi: erc20Abi, eventName: "Transfer" });
type Added = { from: Address; to: Address; amount: Hex };
/**
 * An RPC that adds logs of the token to a block, whether or not anything was transferred. Without one,
 * to the newest. They are also in the receipts, where they are read when one block has very many.
 */
const adding = (logs: Added[], block?: bigint) => through(async (method, params, answer) => {
  const isAboutReceipts = method === "eth_getBlockReceipts";
  if (method !== "eth_getLogs" && !isAboutReceipts) return answer();
  const [asked] = params as [Hex | { fromBlock: Hex; toBlock: Hex }];
  const { fromBlock, toBlock } = typeof asked === "string" ? { fromBlock: asked, toBlock: asked } : asked;
  const at = block ?? (await chain.client.getBlockNumber());
  const real = (await answer()) as unknown[];
  if (BigInt(fromBlock) > at || BigInt(toBlock) < at) return real;
  const added = logs.map(({ from, to, amount }, i) => ({
    address: token, blockNumber: numberToHex(at), blockHash: pad("0x1"), logIndex: numberToHex(100 + i), transactionHash: pad("0x2"),
    topics: [TRANSFER, pad(from), pad(to)], data: pad(amount), removed: false,
  }));
  return [...real, ...(isAboutReceipts ? [{ logs: added }] : added)];
});
/** Transfers that change nothing, because every second one brings the tokens back. */
const backAndForth = (pairs: number, from: Address, to: Address) =>
  Array.from({ length: pairs }, (): Added[] => [{ from, to, amount: "0x1" }, { from: to, to: from, amount: "0x1" }]).flat();

const explorer = (topHolders: () => Promise<Holder[]>) => ({ topHolders, creationBlock: () => Promise.resolve(null) }) as unknown as Explorer;

describe("a token that can be used", () => {
  it("is described with its transfers of one day and the contracts among its holders", async () => {
    const body = await inspect(fresh(), token);
    expect(body).toMatchObject({
      token: { address: token, symbol: "StagingToken", name: "Staging Token", decimals: 18 }, eligible: true, reasons: [], totalSupply: "1000000",
      transfers24h: 3, // the first two are older than a day
      projections: [{ periodSeconds: 60, transfers: 1, fits: true }, { periodSeconds: 3_600, transfers: 1, fits: true }],
    });
    expect(body.contracts).toEqual([
      { address: pool, name: null, balance: "400000", shareOfSupplyBps: 4_000, isBurn: false },
      { address: DEAD, name: null, balance: "250001", shareOfSupplyBps: 2_500, isBurn: true },
      { address: vault, name: "Staging USD", balance: "20000", shareOfSupplyBps: 200, isBurn: false },
    ]);
    expect(body.contractsAmong).toBe("largest-holders");
    expect(body.asOfBlock).toBe(String(await chain.client.getBlockNumber()));
  });

  it("is looked at once, however many ask", async () => {
    let requests = 0;
    const app = fresh({ strangers: through((_method, _params, answer) => { requests += 1; return answer(); }) });
    const [first, ...others] = await Promise.all(Array.from({ length: 8 }, () => inspect(app, token)));
    const needed = requests;
    expect(needed).toBeLessThan(60);
    for (const other of others) expect(other).toEqual(first);
    expect(await inspect(app, token)).toEqual(first);
    expect(requests).toBe(needed);
  });

  it("gets the names of its holders from the explorer, and everything else from its transfers", async () => {
    const holders: Holder[] = [{ address: pool, balance: 200_000n, isContract: true, name: "Pool \u202e of <b>tokens</b>" }];
    const { contracts } = await inspect(fresh({ explorer: explorer(() => Promise.resolve(holders)) }), token);
    expect(contracts).toMatchObject([{ address: pool, name: "Pool of <b>tokens</b>", balance: "400000" }, { address: DEAD, name: null }, { address: vault, name: "Staging USD" }]);
  });

  it("shows what contracts call themselves, and tells pools and borrowed code apart", async () => {
    const { azara } = world;
    const own = await azara.deployToken("StagingToken");
    const [named, exchange, wallet] = [await azara.deployToken("StagingUSD"), "0x00000000000000000000000000000000000000e1", chain.address(8)] as const;
    // Gives the address of the token as the answer to every question, so also for both sides of a pool.
    await chain.client.setCode({ address: exchange, bytecode: `0x73${own.slice(2)}5f5260205ff3` });
    await chain.client.setCode({ address: wallet, bytecode: `0xef0100${pool.slice(2)}` });
    for (const [i, holder] of [wallet, exchange, named].entries()) await azara.mint(own, holder, BigInt(3 - i));
    expect((await inspect(fresh(), own)).contracts.map(({ address, name }) => [address, name])).toEqual([[exchange, "Liquidity pool"], [named, "Staging USD"]]);
    await chain.client.setCode({ address: wallet, bytecode: "0x" });
  });

  it("gets them from its transfers when the explorer fails or knows nobody", async () => {
    for (const answer of [() => Promise.reject(new Error("the explorer is down")), () => Promise.resolve([])]) {
      const { contracts, eligible } = await inspect(fresh({ explorer: explorer(answer) }), token);
      expect(eligible).toBe(true);
      expect(contracts.map(({ address }) => address)).toEqual([pool, DEAD, vault]);
    }
  });

  it("can be so new that nobody holds it", async () => {
    const empty = await world.azara.deployToken("StagingToken");
    expect(await inspect(fresh(), empty)).toMatchObject({ eligible: true, totalSupply: "0", transfers24h: 0, contracts: [] });
  });
});

describe("a token that can't be used", () => {
  it("is none at all", async () => {
    // Asked for something it doesn't know, an old contract may stop with an invalid instruction, which takes all gas.
    const greedy: Address = "0x00000000000000000000000000000000000000fe";
    await chain.client.setCode({ address: greedy, bytecode: "0xfe" });
    for (const address of [ZERO_ADDRESS, chain.address(5), world.azara.factory, greedy]) {
      expect(await inspect(fresh(), address)).toMatchObject({
        token: null, eligible: false, reasons: ["NOT_ERC20"], totalSupply: null, transfers24h: null, projections: [], contracts: [],
      });
    }
  });

  it("changes balances without saying so", async () => {
    const silent = await world.azara.deployToken("SilentToken");
    await world.azara.mint(silent, chain.address(5), 1_000n);
    expect(await inspect(fresh(), silent)).toMatchObject({ eligible: true });
    const shave = [{ type: "function", name: "shave", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [] }] as const;
    await world.azara.call(DEPLOYER, silent, shave, "shave", [chain.address(5), 1n]);
    expect(await inspect(fresh(), silent)).toMatchObject({ token: { symbol: "SILENT" }, eligible: false, reasons: ["BALANCES_DONT_RECONCILE"], contracts: [] });
  });

  it("reports transfers that never happened", async () => {
    const strangers = adding([{ from: chain.address(9), to: chain.address(5), amount: "0x1" }]); // from somebody who never had any
    expect(await inspect(fresh({ strangers }), token)).toMatchObject({ eligible: false, reasons: ["BALANCES_DONT_RECONCILE"], transfers24h: 4, contracts: [] });
  });

  it("may only look like one because the RPC left out a transfer, so it is soon looked at again", async () => {
    let answers = 0;
    const forgetful = through(async (method, _, answer) => {
      const logs = await answer();
      if (method !== "eth_getLogs" || !Array.isArray(logs) || logs.length === 0) return logs;
      answers += 1;
      return answers === 2 ? logs.slice(1) : logs; // the first one only serves to count
    });
    const app = fresh({ strangers: forgetful });
    expect(await inspect(app, token)).toMatchObject({ eligible: false, reasons: ["BALANCES_DONT_RECONCILE"] });
    expect(await inspect(app, token)).toMatchObject({ eligible: false });
    const now = performance.now.bind(performance);
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now() + 31_000);
    try {
      expect(await inspect(app, token)).toMatchObject({ eligible: true, reasons: [] });
    } finally {
      clock.mockRestore();
    }
  });

  it("was found out by the indexer, whatever its last day looks like", async () => {
    const app = fresh();
    expect(await inspect(app, token)).toMatchObject({ eligible: true });
    const row = { address: token, symbol: "StagingToken", name: "Staging Token", decimals: 18 };
    await world.db.insert(tokens).values({ ...row, status: "unreliable" });
    expect(await inspect(app, token)).toMatchObject({ eligible: false, reasons: ["BALANCES_DONT_RECONCILE"], contracts: [] });
    await world.db.update(tokens).set({ status: "over_capacity" });
    expect(await inspect(app, token)).toMatchObject({ eligible: false, reasons: ["CAPACITY"], contracts: [] });
  });
});

describe("a token that is busy", () => {
  /** The last day has three real transfers, and two for each pair. */
  const busy = (pairs: number, other = chain.address(6)) => adding(backAndForth(pairs, chain.address(5), other));

  it("fits only into periods that are short enough", async () => {
    // At this pace 19.2 days have 300,000 transfers, which is as much as an epoch should have.
    const config = { ...world.config, allowedPeriods: [3_600n, 1_658_880n, 1_658_900n] };
    expect(await inspect(fresh({ config, strangers: busy(7_811) }), token)).toMatchObject({
      eligible: true, transfers24h: 15_625, contracts: [{ address: pool }, { address: DEAD }, { address: vault }],
      projections: [{ periodSeconds: 3_600, transfers: 652, fits: true }, { periodSeconds: 1_658_880, transfers: 300_000, fits: true }, { periodSeconds: 1_658_900, transfers: 300_004, fits: false }],
    });
  });

  it("gets its largest holders from the explorer when its history is too long to read", async () => {
    const holders: Holder[] = [
      { address: chain.address(5), balance: 300_000n, isContract: false, name: null },
      { address: pool, balance: 200_000n, isContract: true, name: null },
      { address: ZERO_ADDRESS, balance: 100_000n, isContract: false, name: null },
      { address: DEAD, balance: 9_000_000n, isContract: false, name: null },
    ];
    const app = fresh({ strangers: busy(49_999), explorer: explorer(() => Promise.resolve(holders)) });
    expect(await inspect(app, token)).toMatchObject({
      eligible: true, transfers24h: 100_001, contractsAmong: "largest-holders",
      contracts: [{ address: pool, balance: "200000" }, { address: DEAD, balance: "9000000", shareOfSupplyBps: 10_000 }], // more than there is
    });
  });

  it("shows the contracts that move it when nobody can name its largest holders", async () => {
    const silent = explorer(() => Promise.reject(new Error("403")));
    const active = { contractsAmong: "active-accounts", contracts: [{ address: pool, balance: "400000", shareOfSupplyBps: 4_000 }, { address: DEAD }] }; // and not the vault
    expect(await inspect(fresh({ strangers: busy(49_999, pool), explorer: silent }), token)).toMatchObject({ ...active, eligible: true, transfers24h: 100_001 });
    // Most tokens have a quiet day after a long life.
    const old = adding(backAndForth(50_000, chain.address(DEPLOYER), chain.address(6)), longAgo);
    expect(await inspect(fresh({ strangers: old, explorer: silent }), token)).toMatchObject({ ...active, eligible: true, transfers24h: 3 });
  });

  it("is refused when no period is short enough, or when nobody can even count", async () => {
    const config = { ...world.config, allowedPeriods: [1_658_900n] };
    expect(await inspect(fresh({ config, strangers: busy(7_811) }), token)).toMatchObject({
      eligible: false, reasons: ["CAPACITY"], transfers24h: 15_625, projections: [{ fits: false }], contracts: [],
    });
    expect(await inspect(fresh({ strangers: busy(149_999) }), token)).toMatchObject({
      token: { symbol: "StagingToken" }, eligible: false, reasons: ["CAPACITY"], transfers24h: null, projections: [], contracts: [],
    });
  });
});

describe("a chain that does not answer", () => {
  it("is no verdict about the token", async () => {
    const unavailable = { status: 503, code: "UPSTREAM_UNAVAILABLE" };
    const path = `/v1/tokens/${token}/preflight`;
    expect(await readError(send(fresh({ strangers: rpc() }), path))).toMatchObject(unavailable);

    let isDown = true;
    const app = fresh({ strangers: through((method, _params, answer) => (isDown && method === "eth_getLogs" ? Promise.reject(new Error("limit exceeded")) : answer())) });
    expect(await readError(send(app, path))).toMatchObject(unavailable);
    isDown = false;
    expect(await inspect(app, token)).toMatchObject({ eligible: true });
  });

  it("turns visitors away before too many wait for it", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const app = fresh({ strangers: through(async (_method, _params, answer) => { await held; return answer(); }) });
    const wanted = Array.from({ length: 25 }, (_, i): Address => `0x${(i + 256).toString(16).padStart(40, "0")}`);
    const seen: number[] = [];
    const answers = wanted.map(async (address) => {
      const { status } = await send(app, `/v1/tokens/${address}/preflight`);
      seen.push(status);
    });
    // Two are looked at and twenty wait. Whoever comes last is told so at once.
    await vi.waitFor(() => { expect(seen).toEqual([503, 503, 503]); });
    release();
    await Promise.all(answers);
    expect(seen.slice(3)).toEqual(Array<number>(22).fill(200));
  });

  it("checks only three tokens at the same time for one visitor", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const app = fresh({ strangers: through(async (_method, _params, answer) => { await held; return answer(); }) });
    const from = (visitor: string, i: number) =>
      Promise.resolve(app.request(`/v1/tokens/0x${(i + 256).toString(16).padStart(40, "0")}/preflight`, { headers: { "X-Real-IP": visitor } }));
    const answers = [0, 1, 2, 3].map((i) => from("203.0.113.7", i));
    const refused = await Promise.race(answers); // nothing else can be answered while the chain is silent
    expect(refused.headers.get("Retry-After")).toBe("30");
    expect(await readError(refused)).toMatchObject({ status: 429, code: "RATE_LIMITED" });
    const other = from("203.0.113.8", 4);
    release();
    expect((await Promise.all(answers)).map(({ status }) => status).sort()).toEqual([200, 200, 200, 429]);
    expect((await other).status).toBe(200);
    expect((await from("203.0.113.7", 5)).status).toBe(200);
  });
});
