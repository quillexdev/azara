// An epoch can have 100,000 recipients. No answer may need longer because of that.
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { openDatabase } from "@azara/db";
import { hashLeaf, verifyProof } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { payoutsResponse, proofResponse } from "@azara/protocol/api";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createWorld, ETHER, fixed, get, PERIOD, send, shares } from "../testing/world.ts";
import type { World } from "../testing/world.ts";

const RECIPIENTS = 100_000;

type Query = { text: string; values: unknown[] };
type Client = { query: (query: string | { text: string }, values?: unknown[]) => Promise<{ rows: { "QUERY PLAN": [{ Plan: Node }] }[] }> };
type Node = { "Relation Name"?: string; "Actual Rows": number; "Actual Loops": number; "Rows Removed by Filter"?: number; Plans?: Node[] };

let chain: TestChain;
let world: World;
let address: Address;
let result: Awaited<ReturnType<World["propose"]>>;
/** In the order of the list. */
let expected: { account: Address; amount: bigint }[];

beforeAll(async () => {
  chain = await startChain();
  world = await createWorld(chain);
  // Every size appears about twenty times, so the order depends on the accounts as well.
  const policy = fixed({ shares: shares(Array.from({ length: RECIPIENTS }, (_, i) => ((i * 7_919) % 5_000) + 1)) });
  const opened = await world.open(policy, { isUnknown: true, claimWindow: 100_000n });
  address = opened.address;
  await chain.wait(PERIOD);
  result = await world.payOut(address, policy, { id: 1, start: opened.startAt, pool: ETHER });
  await world.index();
  await world.db.execute(sql`
    insert into claims select distributor, epoch_id, account, account, amount, data_hash, 1 from payouts where tree_index % 2 = 0`);
  expected = [...result.payouts].sort((a, b) => (a.amount === b.amount ? (a.account < b.account ? 1 : -1) : a.amount < b.amount ? 1 : -1));
});
afterAll(async () => {
  await world.database.drop();
  chain.stop();
});

const payout = (index: number) => {
  const found = expected[index];
  if (found === undefined) throw new Error(`there is no payout ${index}`);
  return found;
};
/** A cursor to what follows this payout. */
const after = (index: number) => Buffer.from(JSON.stringify([String(payout(index).amount), payout(index).account])).toString("base64url");
const path = () => `/v1/distributors/${address}/epochs/1`;

it("the end of the list fits to its beginning", async () => {
  const first = await get(world.app, payoutsResponse, `${path()}/payouts?limit=100`);
  expect(first.items.map(({ account }) => account)).toEqual(expected.slice(0, 100).map(({ account }) => account));
  expect(first.nextCursor).toBe(after(99));
  const nearTheEnd = await get(world.app, payoutsResponse, `${path()}/payouts?limit=100&cursor=${after(RECIPIENTS - 151)}`);
  const last = await get(world.app, payoutsResponse, `${path()}/payouts?limit=100&cursor=${nearTheEnd.nextCursor ?? ""}`);
  expect([...nearTheEnd.items, ...last.items].map(({ account }) => account)).toEqual(expected.slice(-150).map(({ account }) => account));
  expect(last.nextCursor).toBeNull();
});

it("every proof is right", async () => {
  for (const index of [0, 1, 49_999, RECIPIENTS - 1]) {
    const { account, amount } = payout(index);
    const { proof } = await get(world.app, proofResponse, `${path()}/proof/${account}`);
    expect(proof.length).toBeGreaterThanOrEqual(16);
    expect(verifyProof(result.root, hashLeaf({ chainId: 46_630n, distributor: address, epochId: 1n, account, amount }), proof)).toBe(true);
  }
});

it("no query reads everything more than once, even before Postgres has looked at the tables", async () => {
  expect(await findSlow(RECIPIENTS + 500)).toEqual([]);
});

it("no query reads more than what the answer shows", async () => {
  // Postgres does this by itself within a minute. Only the owner of the tables may ask for it.
  const owner = openDatabase({ url: world.database.urls.migrator });
  await owner.db.execute(sql`analyze`);
  await owner.close();
  expect(await findSlow(500)).toEqual([]);
});

/** Queries that go through more than `most` payouts and claims. */
async function findSlow(most: number) {
  const { account } = payout(RECIPIENTS - 1);
  const paths = [
    `${path()}/payouts?limit=100`, `${path()}/payouts?limit=100&cursor=${after(70_000)}`, `${path()}/payouts?account=${account}`, `${path()}/proof/${account}`, path(),
    `/v1/accounts/${account}/payouts`, `/v1/accounts/${account}/payouts?status=claimable`, `/v1/distributors/${address}`, "/v1/distributors", "/v1/distributors?sort=claimed", "/v1/stats", "/v1/status",
  ];
  const slow: { path: string; text: string; rows: number }[] = [];
  for (const one of paths) {
    const queries = await record(async () => { expect((await send(world.app, one)).status, one).toBe(200); });
    expect(queries.length, one).toBeGreaterThan(0);
    for (const { text, values } of queries) {
      const { rows: [answer] } = await client().query(`explain (analyze, format json) ${text}`, values);
      const rows = answer === undefined ? Number.POSITIVE_INFINITY : rowsRead(answer["QUERY PLAN"][0].Plan);
      if (rows > most) slow.push({ path: one, text, rows });
    }
  }
  return slow;
}

const client = () => (world.db as unknown as { $client: Client }).$client;

/** The queries that `work` sends to the database. */
async function record(work: () => Promise<void>): Promise<Query[]> {
  const queries: Query[] = [];
  const pool = client();
  const query = pool.query.bind(pool);
  pool.query = (what, values = []) => {
    queries.push({ text: typeof what === "string" ? what : what.text, values });
    return query(what, values);
  };
  await work();
  pool.query = query;
  return queries;
}

/** How many rows of payouts and claims a plan went through. */
function rowsRead(node: Node): number {
  const isLarge = node["Relation Name"] === "payouts" || node["Relation Name"] === "claims";
  const own = isLarge ? (node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0)) * node["Actual Loops"] : 0;
  return (node.Plans ?? []).reduce((sum, inner) => sum + rowsRead(inner), own);
}
