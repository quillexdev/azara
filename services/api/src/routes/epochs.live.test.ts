import { gunzipSync, gzipSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import { ATTESTER, ISSUER, PUBLISHER } from "@azara/chain/testing/azara";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { distributors, epochs, ledgers, payouts, policies, reviews } from "@azara/db/schema";
import { canonicalizePolicy, hashLeaf, hashLedger, hashPolicy, verifyProof, writeResult } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi, EPOCH_STATUSES } from "@azara/protocol/abi";
import { accountPayoutsResponse, epochResponse, epochsResponse, payoutsResponse, proofResponse } from "@azara/protocol/api";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import lastBuild from "../../../../engine/verdict.json" with { type: "json" };
import { createWorld, ETHER, fixed, get, getPages, holders, PERIOD, readError, send, shares } from "../testing/world.ts";
import type { World } from "../testing/world.ts";

const REVIEW = 15n;
const WINDOW = 600n;
const STRANGER = 9;
const policy = fixed({ shares: shares([1, 2, 3, 4, 5]) });
const accounts = policy.shares.map(({ account }) => account);
const [first = "0x", , , , fifth = "0x"] = accounts;

let chain: TestChain;
const worlds: World[] = [];

beforeAll(async () => {
  chain = await startChain();
});
afterAll(async () => {
  await Promise.all(worlds.map(({ database }) => database.drop()));
  chain.stop();
});

async function start(...change: Parameters<typeof createWorld> extends [TestChain, ...infer Rest] ? Rest : never) {
  const world = await createWorld(chain, ...change);
  worlds.push(world);
  return world;
}

/** A distributor whose first period has just ended. */
async function startPeriod(world: World, options: Parameters<World["open"]>[1] = {}) {
  const created = await world.open(policy, options);
  await chain.wait(PERIOD);
  return created;
}

const act = (world: World, from: number, address: Address, name: "cancel" | "close", id: number) =>
  world.azara.call(from, address, distributorAbi, name, [BigInt(id)]);

/** What the API says about an epoch. Fails when the contract says something else about its state. */
async function readEpoch(world: World, address: Address, id: number) {
  await world.index();
  const epoch = await get(world.app, epochResponse, `/v1/distributors/${address}/epochs/${id}`);
  const status = await chain.client.readContract({ abi: distributorAbi, address, functionName: "statusOf", args: [BigInt(id)] });
  expect(epoch.status).toBe(EPOCH_STATUSES[status]?.toLowerCase());
  return epoch;
}

const listFor = async (world: World, account: Address, status?: string) =>
  (await get(world.app, accountPayoutsResponse, `/v1/accounts/${account}/payouts${status === undefined ? "" : `?status=${status}`}`)).items;

describe("an epoch", () => {
  it("stays hidden until it is on chain, and then has every state in turn", async () => {
    const world = await start();
    const { address, startAt } = await startPeriod(world);
    await world.index();
    const { root, dataHash, total, ledger, payouts: computed } = await world.propose(address, policy, { id: 1, start: startAt, pool: ETHER });
    const path = `/v1/distributors/${address}/epochs/1`;

    // The publisher has stored everything, but nobody has seen the proposal on chain.
    expect(await world.db.select().from(payouts)).toHaveLength(5);
    for (const hidden of [path, `${path}/payouts`, `${path}/proof/${first}`]) {
      expect(await readError(send(world.app, hidden)), hidden).toMatchObject({ status: 404, code: "EPOCH_NOT_FOUND" });
    }
    expect(await listFor(world, first)).toEqual([]);

    const proposed = await readEpoch(world, address, 1);
    expect(proposed).toMatchObject({
      distributor: address, distributorName: null, asset: { symbol: "ETH" }, id: 1, status: "proposed", root, dataHash, policyHash: hashPolicy(policy), policy,
      periodStart: Number(startAt), periodEnd: Number(startAt + PERIOD), periodsCovered: 1, pool: String(ETHER), total: String(total), dust: String(ETHER - total),
      claimed: "0", recipients: 5, claimedCount: 0, claimableAt: null, expiresAt: null, ledgerBytes: ledger.length, dataUri: `https://api.example/v1/ledgers/${dataHash}`,
      cancelledBy: null, cancelledAt: null, review: null, engines: { publisher: "TypeScript", attester: "Rust", attesterLevel: "rust" },
    });
    expect(proposed.tx).toEqual({ propose: expect.stringMatching(/^0x[0-9a-f]{64}$/) as string, attest: null, cancel: null, close: null });
    expect((await get(world.app, payoutsResponse, `${path}/payouts`)).items).toHaveLength(5);
    // It can still be stopped by everybody who takes part, so nobody is told to expect it.
    expect(await listFor(world, first)).toEqual([]);

    await world.azara.attest(address, 1n, { root, dataHash });
    const review = await readEpoch(world, address, 1);
    expect(review.status).toBe("review");
    expect(review.tx.attest).not.toBeNull();
    const expected = { distributor: address, epochId: 1, amount: String(computed[0]?.amount), claimableAt: review.claimableAt, expiresAt: review.expiresAt };
    expect(await listFor(world, first)).toMatchObject([{ ...expected, status: "upcoming", proof: null, claim: null }]);

    await chain.wait(REVIEW);
    expect(await readEpoch(world, address, 1)).toMatchObject({ status: "open" });
    const [claimable] = await listFor(world, first);
    expect(claimable).toMatchObject({ ...expected, status: "claimable", claim: null });

    // What the list says is all that the contract needs.
    await world.azara.call(STRANGER, address, distributorAbi, "claim", [1n, first, BigInt(claimable?.amount ?? 0), claimable?.proof]);
    expect(await chain.client.getBalance({ address: first })).toBe(BigInt(claimable?.amount ?? 0));
    expect(await readEpoch(world, address, 1)).toMatchObject({ status: "open", claimed: claimable?.amount, claimedCount: 1 });
    const [claimed] = await listFor(world, first);
    expect(claimed).toMatchObject({ ...expected, status: "claimed", proof: null, claim: { sentTo: first } });
    const { items } = await get(world.app, payoutsResponse, `${path}/payouts?account=${first}`);
    expect(items).toMatchObject([{ account: first, claim: claimed?.claim }]);

    await chain.wait(WINDOW);
    expect(await readEpoch(world, address, 1)).toMatchObject({ status: "ended" });
    expect(await listFor(world, fifth)).toMatchObject([{ status: "expired", proof: null, claim: null }]);
    await act(world, STRANGER, address, "close", 1);
    const closed = await readEpoch(world, address, 1);
    expect(closed).toMatchObject({ status: "closed", claimed: claimable?.amount });
    expect(closed.tx.close).not.toBeNull();
    expect(await listFor(world, fifth)).toMatchObject([{ status: "expired" }]);
    expect(await listFor(world, first)).toMatchObject([{ status: "claimed" }]);
  });

  it("names who has cancelled it, whoever that was", async () => {
    const world = await start();
    const { address, startAt } = await startPeriod(world);
    const again = { start: startAt, pool: ETHER };

    const byIssuer = await world.propose(address, policy, { id: 1, ...again });
    await world.azara.attest(address, 1n, byIssuer);
    await act(world, ISSUER, address, "cancel", 1);
    await world.propose(address, policy, { id: 2, ...again });
    await act(world, PUBLISHER, address, "cancel", 2);
    await world.propose(address, policy, { id: 3, ...again });
    await act(world, ATTESTER, address, "cancel", 3);
    await world.propose(address, policy, { id: 4, ...again });
    await chain.wait(121);
    expect(await readEpoch(world, address, 4)).toMatchObject({ status: "stale", cancelledBy: null });
    await act(world, STRANGER, address, "cancel", 4);
    for (const [i, cancelledBy] of ["issuer", "publisher", "attester", "anyone"].entries()) {
      const epoch = await readEpoch(world, address, i + 1);
      expect(epoch).toMatchObject({ status: "cancelled", cancelledBy });
      expect(epoch.tx.cancel).not.toBeNull();
      expect(epoch.cancelledAt).toBeGreaterThan(epoch.proposedAt);
    }
    expect(await listFor(world, first)).toEqual([]);

    const { items } = await get(world.app, epochsResponse, `/v1/distributors/${address}/epochs`);
    expect(items.map(({ id, status }) => [id, status])).toEqual([[4, "cancelled"], [3, "cancelled"], [2, "cancelled"], [1, "cancelled"]]);
    const pages = await getPages(world.app, epochsResponse, `/v1/distributors/${address}/epochs?limit=3`);
    expect(pages.map((page) => page.map(({ id }) => id))).toEqual([[4, 3, 2], [1]]);
  });

  it("says that it is the first by new rules, also when the one before it was that too and got cancelled", async () => {
    const world = await start();
    const { address, startAt } = await world.open(policy);
    const [other, third] = [fixed({ shares: shares([5, 4, 3, 2, 1]) }), fixed({ minPool: "7" })];
    const periodOf = (index: number) => ({ start: startAt + BigInt(index) * PERIOD, pool: 1_000n });
    const schedule = (next: typeof policy) => world.azara.call(ISSUER, address, distributorAbi, "schedulePolicy", [hashPolicy(next)]);
    await chain.wait(PERIOD);
    await world.propose(address, policy, { id: 1, ...periodOf(0) });
    await act(world, ISSUER, address, "cancel", 1);
    await world.payOut(address, policy, { id: 2, ...periodOf(0) });
    await schedule(other);
    await chain.wait(2n * PERIOD);
    await world.payOut(address, policy, { id: 3, ...periodOf(1) });
    for (const id of [4, 5]) {
      await world.propose(address, other, { id, ...periodOf(2) });
      await act(world, ISSUER, address, "cancel", id);
    }
    await world.payOut(address, other, { id: 6, ...periodOf(2) });
    await schedule(third);
    await chain.wait(2n * PERIOD);
    await world.payOut(address, other, { id: 7, ...periodOf(3) });
    await world.propose(address, third, { id: 8, ...periodOf(4) });
    await world.index();

    const expected = [[8, 7], [7, null], [6, 3], [5, 3], [4, 3], [3, null], [2, null], [1, null]];
    const pages = await getPages(world.app, epochsResponse, `/v1/distributors/${address}/epochs?limit=3`);
    expect(pages.flat().map(({ id, rulesChangedAfter }) => [id, rulesChangedAfter])).toEqual(expected);
    for (const [id, rulesChangedAfter] of expected) expect(await readEpoch(world, address, id ?? 0)).toMatchObject({ rulesChangedAfter });
  });

  it("names whom its own rules pay, also when the next ones pay the holders of another token", async () => {
    const world = await start();
    const { azara, db } = world;
    const [old, next] = [holders(await azara.deployToken("StagingToken")), holders(await azara.deployToken("StagingUSD"))];
    const { address, startAt } = await world.open(old);
    await db.insert(policies).values({ hash: hashPolicy(next), body: next, canonical: canonicalizePolicy(next) });
    await azara.call(ISSUER, address, distributorAbi, "schedulePolicy", [hashPolicy(next)]);
    await chain.wait(2n * PERIOD);
    for (const [index, rules] of [old, next].entries()) {
      const [epochId, periodStart] = [BigInt(index + 1), startAt + BigInt(index) * PERIOD];
      const result = await azara.propose(address, {
        epochId, policyHash: hashPolicy(rules), periodStart, periodEnd: periodStart + PERIOD, pool: 1_000n, shares: [{ account: first, share: 1n }],
      });
      await azara.attest(address, epochId, result);
      await chain.wait(REVIEW);
    }
    const [coin, dollar] = [await readEpoch(world, address, 1), await readEpoch(world, address, 2)].map(({ payees }) => payees);
    expect(coin).toEqual({ kind: "holders", token: { address: old.token, symbol: "StagingToken", name: "Staging Token", decimals: 18 } });
    expect(dollar).toEqual({ kind: "holders", token: { address: next.token, symbol: "StagingUSD", name: "Staging USD", decimals: 6 } });
  });

  it("shows what the attester checked, but only about this ledger", async () => {
    const world = await start();
    const { address, startAt } = await startPeriod(world);
    const { dataHash } = await world.propose(address, policy, { id: 1, start: startAt, pool: ETHER });
    const checks = [{ id: "A1", passed: true, detail: "The factory created this distributor." }];
    const row = {
      distributor: address, epochId: 1, proposal: "0x01", attempt: 1, verdict: "attested" as const, checks, engineSha256: "ab".repeat(32),
      checkedAt: new Date(1_800_000_000_000),
    };
    await world.database.attester.db.insert(reviews).values({ ...row, dataHash: `0x${"00".repeat(32)}` });
    expect((await readEpoch(world, address, 1)).review).toBeNull();
    await world.database.attester.db.update(reviews).set({ dataHash });
    // Nobody has published a verdict about an engine with this hash, so nothing is said about it.
    expect(await readEpoch(world, address, 1)).toMatchObject({
      review: { verdict: "attested", checks, checkedAt: 1_800_000_000 }, engines: { publisher: "TypeScript", attester: null, attesterLevel: "unknown" },
    });
    await world.database.attester.db.update(reviews).set({ engineSha256: lastBuild.engineSha256 });
    expect((await readEpoch(world, address, 1)).engines).toEqual({ publisher: "TypeScript", attester: "Rust", attesterLevel: "rust" });
  });

  it("names no engine of operators that belong to somebody else", async () => {
    const world = await start();
    const { address, startAt } = await startPeriod(world);
    const { root, dataHash } = await world.propose(address, policy, { id: 1, start: startAt, pool: ETHER });
    const engines = async () => (await readEpoch(world, address, 1)).engines;
    expect(await engines()).toEqual({ publisher: "TypeScript", attester: "Rust", attesterLevel: "rust" });
    const stranger = chain.address(STRANGER);
    await world.db.update(distributors).set({ attester: stranger });
    expect(await engines()).toEqual({ publisher: "TypeScript", attester: null, attesterLevel: "unknown" });
    await world.db.update(epochs).set({ publisher: stranger });
    expect(await engines()).toEqual({ publisher: null, attester: null, attesterLevel: "unknown" });
    // The issuer goes over to Azara's operators. That says nothing about who had confirmed this epoch.
    await world.db.update(distributors).set({ attester: chain.address(ATTESTER) });
    await world.azara.attest(address, 1n, { root, dataHash });
    expect(await engines()).toEqual({ publisher: null, attester: null, attesterLevel: "unknown" });
  });

  it("covers several periods when its length says so, and one when nobody knows the rules", async () => {
    const world = await start();
    const known = await startPeriod(world);
    const unknown = await world.open(policy, { isUnknown: true });
    await chain.wait(2n * PERIOD);
    await world.propose(known.address, policy, { id: 1, start: known.startAt, end: known.startAt + 3n * PERIOD, pool: ETHER });
    expect(await readEpoch(world, known.address, 1)).toMatchObject({ periodsCovered: 3, policy, payees: { kind: "fixed", count: 5 } });

    const other = await start();
    const secret = await other.open(policy, { isUnknown: true });
    await chain.wait(2n * PERIOD);
    await other.propose(secret.address, policy, { id: 1, start: secret.startAt, end: secret.startAt + 2n * PERIOD, pool: ETHER });
    expect(await readEpoch(other, secret.address, 1)).toMatchObject({
      periodsCovered: 1, policy: null, payees: { kind: "unknown" }, policyHash: hashPolicy(policy),
    });
    expect(unknown.address).not.toBe(secret.address);
  });

  it("without a ledger still shows what the chain knows", async () => {
    const world = await start();
    const { address, startAt } = await startPeriod(world);
    const { dataHash } = await world.propose(address, policy, { id: 1, start: startAt, pool: ETHER });
    await world.db.delete(payouts);
    await world.db.delete(ledgers);
    expect(await readEpoch(world, address, 1)).toMatchObject({ status: "proposed", dataHash, ledgerBytes: null, recipients: 5 });
    const path = `/v1/distributors/${address}/epochs/1`;
    expect((await get(world.app, payoutsResponse, `${path}/payouts`)).items).toEqual([]);
    expect(await readError(send(world.app, `${path}/proof/${first}`))).toMatchObject({ status: 404, code: "LEDGER_NOT_FOUND" });
    expect(await readError(send(world.app, `/v1/ledgers/${dataHash}`))).toMatchObject({ status: 404, code: "LEDGER_NOT_FOUND" });
  });
});

describe("the payouts of an epoch", () => {
  it("come in pages, the largest first, also when many are equal", async () => {
    const world = await start();
    const many = fixed({ shares: shares([...Array<number>(60).fill(7), 9, 8, 1]) });
    const { address, startAt } = await world.open(many);
    await chain.wait(PERIOD);
    const { payouts: computed } = await world.propose(address, many, { id: 1, start: startAt, pool: ETHER });
    await world.index();
    const pages = await getPages(world.app, payoutsResponse, `/v1/distributors/${address}/epochs/1/payouts?limit=20`);
    expect(pages.map((page) => page.length)).toEqual([20, 20, 20, 3]);
    const expected = [...computed].sort((a, b) => (a.amount === b.amount ? (a.account < b.account ? 1 : -1) : a.amount < b.amount ? 1 : -1));
    expect(pages.flat().map(({ account, amount }) => [account, amount])).toEqual(expected.map(({ account, amount }) => [account, String(amount)]));
  });

  it("belong to the ledger that is on chain, and to no other one", async () => {
    const world = await start();
    const { address, startAt } = await startPeriod(world);
    await world.propose(address, policy, { id: 1, start: startAt, pool: ETHER });
    await world.index();
    const path = `/v1/distributors/${address}/epochs/1`;
    expect((await get(world.app, payoutsResponse, `${path}/payouts`)).items).toHaveLength(5);
    await world.db.update(payouts).set({ dataHash: `0x${"00".repeat(32)}` }).where(eq(payouts.account, first));
    expect((await get(world.app, payoutsResponse, `${path}/payouts`)).items.map(({ account }) => account)).not.toContain(first);
    expect(await readError(send(world.app, `${path}/proof/${first}`))).toMatchObject({ code: "PAYOUT_NOT_FOUND" });
  });
});

describe("a proof", () => {
  it("leads from every payout to the root on chain", async () => {
    const world = await start();
    for (const size of [1, 2, 7]) {
      const some = fixed({ shares: shares(Array.from({ length: size }, (_, i) => i + 1)) });
      const { address, startAt } = await world.open(some);
      await chain.wait(PERIOD);
      const { root, payouts: computed } = await world.propose(address, some, { id: 1, start: startAt, pool: ETHER });
      await world.index();
      for (const { account, amount } of computed) {
        const answer = await get(world.app, proofResponse, `/v1/distributors/${address}/epochs/1/proof/${account}`);
        expect(answer).toMatchObject({ account, amount: String(amount) });
        const leaf = hashLeaf({ chainId: 46_630n, distributor: address, epochId: 1n, account, amount });
        expect(verifyProof(root, leaf, answer.proof)).toBe(true);
      }
      const missing = chain.address(STRANGER);
      expect(await readError(send(world.app, `/v1/distributors/${address}/epochs/1/proof/${missing}`))).toMatchObject({ status: 404, code: "PAYOUT_NOT_FOUND" });
    }
  });
});

describe("the payouts of an account", () => {
  it("come from every distributor, the newest first, and can be narrowed down to one state", async () => {
    const world = await start();
    const opened = [];
    for (let i = 0; i < 3; i++) opened.push(await world.open(policy, { claimWindow: 100_000n }));
    await chain.wait(PERIOD);
    const results = [];
    for (const { address, startAt } of opened) results.push(await world.payOut(address, policy, { id: 1, start: startAt, pool: ETHER }));
    const [a, b, c] = opened.map(({ address }) => address);
    await world.index();
    const claimable = await listFor(world, fifth, "claimable");
    expect(claimable.map(({ distributor }) => distributor)).toEqual([c, b, a]);
    expect(claimable.every(({ proof }) => proof !== null && proof.length > 0)).toBe(true);
    expect(await listFor(world, fifth, "claimed")).toEqual([]);

    const [, second] = results;
    if (b === undefined || second === undefined) throw new Error("there are three distributors");
    await world.claim(b, 1, second, fifth);
    await world.index();
    expect((await listFor(world, fifth, "claimed")).map(({ distributor }) => distributor)).toEqual([b]);
    expect((await listFor(world, fifth, "claimable")).map(({ distributor }) => distributor)).toEqual([c, a]);
    expect((await listFor(world, fifth)).map(({ status }) => status)).toEqual(["claimable", "claimed", "claimable"]);

    const pages = await getPages(world.app, accountPayoutsResponse, `/v1/accounts/${fifth}/payouts?limit=2`);
    expect(pages.map((page) => page.map(({ distributor }) => distributor))).toEqual([[c, b], [a]]);
  });

  it("include a claim from an epoch that Azara did not compute, and leave out the proof of a lost ledger", async () => {
    const world = await start();
    const { address, startAt } = await startPeriod(world, { claimWindow: 100_000n });
    const result = await world.payOut(address, policy, { id: 1, start: startAt, pool: ETHER });
    await world.index();
    await world.db.delete(ledgers);
    expect(await listFor(world, fifth)).toMatchObject([{ status: "claimable", proof: null }]);

    await world.db.delete(payouts);
    expect(await listFor(world, fifth)).toEqual([]);
    const amount = await world.claim(address, 1, result, fifth);
    await world.index();
    expect(await listFor(world, fifth)).toMatchObject([{ status: "claimed", amount: String(amount), epochId: 1, claim: { sentTo: fifth } }]);
  });
});

describe("the files of an epoch", () => {
  const download = (world: World, path: string, encoding?: string) =>
    send(world.app, path, encoding === undefined ? {} : { headers: { "Accept-Encoding": encoding } });
  const bytesOf = async (response: Response) => new Uint8Array(await response.arrayBuffer());

  it("are the bytes that were hashed, packed or not", async () => {
    const world = await start();
    const { address, startAt } = await startPeriod(world);
    const result = await world.propose(address, policy, { id: 1, start: startAt, pool: ETHER });
    const path = `/v1/ledgers/${result.dataHash}`;

    const packed = await download(world, path, "gzip, deflate, br");
    expect(Object.fromEntries(packed.headers)).toMatchObject({
      "content-type": "text/plain; charset=utf-8", "content-encoding": "gzip", "cache-control": "public, max-age=31536000, immutable", vary: "Accept-Encoding",
    });
    const body = await bytesOf(packed);
    expect(packed.headers.get("Content-Length")).toBe(String(body.length));
    expect(hashLedger(new Uint8Array(gunzipSync(body)))).toBe(result.dataHash);

    const plain = await download(world, path);
    expect(plain.headers.get("Content-Encoding")).toBeNull();
    expect(await bytesOf(plain)).toEqual(result.ledger);

    const computed = await download(world, `${path}/result`);
    expect(computed.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(await bytesOf(computed)).toEqual(writeResult(result));
  });

  it("arrive whole when they are larger than one slice, and as they are stored even when that is wrong", async () => {
    const world = await start();
    const content = randomBytes(3_500_000);
    const dataHash: Hex = `0x${"cd".repeat(32)}`; // not the hash of this content, which is for the browser to find out
    const bodyGzip = gzipSync(content);
    await world.db.insert(ledgers).values({ dataHash, bodyGzip, rawBytes: content.length, resultGzip: gzipSync("x"), tree: new Uint8Array(32) });
    const path = `/v1/ledgers/${dataHash}`;
    expect(Buffer.from(await bytesOf(await download(world, path, "gzip"))).equals(bodyGzip)).toBe(true);
    expect(Buffer.from(await bytesOf(await download(world, path))).equals(content)).toBe(true);
    const head = await send(world.app, path, { method: "HEAD", headers: { "Accept-Encoding": "gzip" } });
    expect(head.headers.get("Content-Length")).toBe(String(bodyGzip.length));

    // The rest of a file that disappears never looks like its end.
    const { body } = await download(world, path, "gzip");
    const reader = body?.getReader();
    expect((await reader?.read())?.value).toHaveLength(131_072);
    await world.db.delete(ledgers);
    await expect(reader?.read()).rejects.toThrow("ended after 131072");
  });
});
