import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { DEPLOYER } from "@azara/chain/testing/azara";
import { chunk } from "@azara/db";
import { policies, tokens } from "@azara/db/schema";
import { canonicalizePolicy, hashPolicy, keccak256Hex, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Policy } from "@azara/protocol";
import { policyCreatedResponse } from "@azara/protocol/api";
import { count, eq, sql } from "drizzle-orm";
import { parseAbi } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorld, ETHER, fixed, holders, post, read, readError, rpc, send, shares } from "../testing/world.ts";
import type { World } from "../testing/world.ts";

let chain: TestChain;
let world: World;
let token: Address;

beforeAll(async () => {
  chain = await startChain();
  world = await createWorld(chain);
  token = await world.azara.deployToken("StagingToken");
  await world.azara.mint(token, chain.address(5), 1_000n);
});
afterAll(async () => {
  await world.database.drop();
  chain.stop();
});

const hand = (policy: unknown, app = world.app) => post(app, "/v1/policies", policy);
const stored = async (policy: Policy) => {
  const [row] = await world.db.select().from(policies).where(eq(policies.hash, hashPolicy(policy)));
  return row;
};

describe("handing in rules", () => {
  it("stores them under the hash that the contract will hold", async () => {
    const policy = fixed();
    const response = await hand(policy);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await read(policyCreatedResponse, response)).toEqual({ policyHash: hashPolicy(policy) });
    expect(await stored(policy)).toMatchObject({ body: policy, canonical: canonicalizePolicy(policy) });

    const file = await send(world.app, `/v1/policies/${hashPolicy(policy)}`);
    expect(Object.fromEntries(file.headers)).toMatchObject({ "content-type": "application/json", "cache-control": "public, max-age=31536000, immutable" });
    expect(keccak256Hex(new Uint8Array(await file.arrayBuffer()))).toBe(hashPolicy(policy));
  });

  it("changes nothing the second time, however they are written down, but keeps them for another week", async () => {
    const policy = fixed({ minPool: "2000" });
    await read(policyCreatedResponse, hand(policy));
    await world.db.update(policies).set({ createdAt: sql`now() - interval '6 days'` }).where(eq(policies.hash, hashPolicy(policy)));
    const reversed = Object.fromEntries(Object.entries(policy).reverse());
    expect(await read(policyCreatedResponse, hand(reversed))).toEqual({ policyHash: hashPolicy(policy) });
    const row = await stored(policy);
    expect(row).toMatchObject({ body: policy, canonical: canonicalizePolicy(policy) });
    expect(Date.now() - (row?.createdAt.getTime() ?? 0)).toBeLessThan(60_000);
  });

  it("refuses rules that nobody could follow here", async () => {
    const refused: [unknown, RegExp][] = [
      [{ ...fixed(), version: "azara-policy-2" }, /^version: /],
      [{ ...fixed(), surprise: true }, /surprise/],
      [fixed({ shares: shares([1, 2]).reverse() }), /^shares/],
      [fixed({ shares: shares([0]) }), /^shares/],
      [fixed({ minPool: "01" }), /^minPool: /],
      [fixed({ chainId: "4663" }), /^chainId: this is chain 46630$/],
      [fixed({ asset: token }), /^asset: Azara doesn't pay out this token$/],
      [fixed({ periodSeconds: "7200" }), /^periodSeconds: must be one of 60, 3600$/],
      [fixed({ minPool: String(2n * ETHER + 1n) }), /^minPool: one epoch pays out at most 2 ETH$/],
      [fixed({ asset: world.usd, minPool: "5000000001" }), /^minPool: one epoch pays out at most 5,?000 StagingUSD$/],
      [fixed({ minAmount: String((3n * ETHER) / 2n), shares: shares([1, 2]) }), /^minAmount: nobody can get more than 1\.3\d* ETH from one epoch$/],
      [holders(token, { minAmount: String(2n * ETHER + 1n) }), /^minAmount: nobody can get more than 2 ETH from one epoch$/],
      [[], /./],
      ["text", /./],
      [null, /./],
    ];
    for (const [policy, message] of refused) {
      const error = await readError(hand(policy));
      expect(error, JSON.stringify(policy)).toMatchObject({ status: 422, code: "POLICY_INVALID" });
      expect(error.message).toMatch(message);
    }
    expect((await world.db.select({ rows: count() }).from(policies))[0]?.rows).toBe(2);
  });

  it("does not know every hash", async () => {
    expect(await readError(send(world.app, `/v1/policies/0x${"00".repeat(32)}`))).toMatchObject({
      status: 404, code: "NOT_FOUND", message: "Azara has no rules with this hash.",
    });
  });
});

describe("rules for the holders of a token", () => {
  it("are stored together with the names of the token", async () => {
    const policy = holders(token, { exclude: [token] });
    await read(policyCreatedResponse, hand(policy));
    expect(await stored(policy)).toMatchObject({ body: policy });
    expect(await world.db.select().from(tokens)).toMatchObject([{ address: token, symbol: "StagingToken", name: "Staging Token", decimals: 18, status: "ok" }]);
  });

  it("need a minimum payout, or tiny holders could be too many for one epoch", async () => {
    for (const [change, lowest] of [[{ minAmount: "0" }, "0.000001 ETH"], [{ minAmount: "999999999999" }, "0.000001 ETH"], [{ asset: world.usd, minAmount: "2499" }, "0.0025 StagingUSD"]] as const) {
      const error = await readError(hand(holders(token, change)));
      expect(error).toMatchObject({ status: 422, code: "POLICY_INVALID", message: `minAmount: must be at least ${lowest} when holders share the pool` });
    }
    await read(policyCreatedResponse, hand(holders(token, { asset: world.usd, minAmount: "2500" })));
    await read(policyCreatedResponse, hand(fixed({ minAmount: "0", minPool: "77" })));
  });

  it("are refused when no shares can be computed from it", async () => {
    const reason = async (address: Address, app = world.app) => {
      const error = await readError(hand(holders(address), app));
      expect(error).toMatchObject({ status: 422, code: "TOKEN_NOT_ELIGIBLE" });
      return error.reason;
    };
    expect(await reason(chain.address(5))).toBe("NOT_ERC20");
    expect(await reason(world.azara.factory)).toBe("NOT_ERC20");
    const silent = await world.azara.deployToken("SilentToken");
    await world.azara.mint(silent, chain.address(5), 1_000n);
    await world.azara.call(DEPLOYER, silent, parseAbi(["function shave(address, uint256)"]), "shave", [chain.address(5), 1n]);
    expect(await reason(silent)).toBe("BALANCES_DONT_RECONCILE");
    expect(await world.db.select().from(tokens).where(eq(tokens.address, silent))).toEqual([]);
    await world.db.update(tokens).set({ status: "unreliable" });
    expect(await reason(token)).toBe("BALANCES_DONT_RECONCILE");
    // Rules that were handed in before are no exception.
    expect(await readError(hand(holders(token, { exclude: [token] })))).toMatchObject({ code: "TOKEN_NOT_ELIGIBLE" });
    await world.db.update(tokens).set({ status: "over_capacity" });
    expect(await reason(token)).toBe("CAPACITY");
    await world.db.update(tokens).set({ status: "ok" });
  });

  it("are not stored while the chain can't be asked about the token, but others are", async () => {
    const down = world.another({ strangers: rpc(), client: rpc() });
    const policy = holders(token, { minPool: "9" });
    expect(await readError(hand(policy, down))).toMatchObject({ status: 503, code: "UPSTREAM_UNAVAILABLE" });
    expect(await stored(policy)).toBeUndefined();
    await read(policyCreatedResponse, hand(fixed({ minPool: "9" }), down));
  });
});

describe("rules that nobody uses", () => {
  it("can't fill the database, and never push out those that somebody does use", async () => {
    const { db } = world;
    const used = fixed({ minPool: "123" });
    const planned = fixed({ minPool: "124" });
    const { address } = await world.open(used);
    await world.index();
    await db.insert(policies).values({ hash: hashPolicy(planned), body: planned, canonical: canonicalizePolicy(planned) });
    await db.execute(sql`update distributors set pending_policy = jsonb_build_object('policyHash', ${hashPolicy(planned)}::text, 'effectiveAt', '1') where address = ${address}`);
    await db.update(policies).set({ createdAt: sql`now() - interval '6 days'` });

    const junk = Array.from({ length: 2_100 }, (_, i) => fixed({ minAmount: String(i + 1) }));
    for (const part of chunk(junk)) {
      await db.insert(policies).values(part.map((policy) => ({ hash: hashPolicy(policy), body: policy, canonical: canonicalizePolicy(policy) })));
    }
    const newest = fixed({ minPool: "125", asset: ZERO_ADDRESS });
    await read(policyCreatedResponse, hand(newest));
    expect((await db.select({ rows: count() }).from(policies))[0]?.rows).toBe(2_002);
    for (const policy of [used, planned, newest]) expect(await stored(policy)).toBeDefined();
  });
});
