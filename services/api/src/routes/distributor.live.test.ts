import { ATTESTER, ISSUER } from "@azara/chain/testing/azara";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { tokenStream } from "@azara/db";
import { chainCursors, epochJobs, factories, policies, profiles, sourceChecks, splitters, tokens } from "@azara/db/schema";
import { canonicalizePolicy, hashPolicy, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import { distributorResponse } from "@azara/protocol/api";
import type { DistributorResponse } from "@azara/protocol/api";
import { HOLD_CODES } from "@azara/protocol/errors";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeHead } from "../../../indexer/src/contracts.ts";
import { createWorld, ETHER, fixed, get, holders, PERIOD, readError, rpc, send } from "../testing/world.ts";
import type { World } from "../testing/world.ts";

const policy = fixed();
const FIFTH: Address = "0x0000000000000000000000000000000000000005";

let chain: TestChain;
let world: World;

beforeAll(async () => {
  chain = await startChain();
  world = await createWorld(chain);
});
afterAll(async () => {
  await world.database.drop();
  chain.stop();
});

/** A new app each time, because the funds of a distributor are remembered for some seconds. */
async function read(address: Address): Promise<DistributorResponse> {
  await world.index();
  return get(world.another({}), distributorResponse, `/v1/distributors/${address}`);
}
const asIssuer = (address: Address, name: string, values: readonly unknown[] = []) =>
  world.azara.call(ISSUER, address, distributorAbi, name, values);

describe("a distributor", () => {
  it("is described from its first block on", async () => {
    const { address, startAt, receipt, splitter } = await world.open(policy, {
      fund: 0n, reviewPeriod: 20n, claimWindow: 700n, splitter: { beneficiary: chain.address(6), shareBps: 4_000 },
    });
    const { timestamp } = await chain.client.getBlock({ blockNumber: receipt.blockNumber });
    const body = await read(address);
    expect(body).toEqual({
      address, factory: world.azara.factory, owner: chain.address(ISSUER), pendingOwner: null,
      asset: { address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18 },
      profile: null, profileNonce: "1",
      operators: { publisher: chain.address(1), attester: chain.address(2), azara: true, retired: false },
      reviewPeriod: 20, claimWindow: 700, roleDelay: 120, staleAfter: 120, startAt: Number(startAt),
      policyHash: hashPolicy(policy), policy, recipients: { kind: "fixed", count: 5 },
      pendingPolicy: null, pendingOperators: null,
      totals: { received: "0", claimed: "0", waiting: "0", available: "0" },
      nextEpoch: {
        periodStart: Number(startAt), periodEnd: Number(startAt + PERIOD), periodsCovered: 1, pool: "0", minPool: "1000", belowMinimum: true,
        rolledOver: null,
      },
      hold: null, indexing: null,
      splitters: [{
        address: splitter, beneficiary: chain.address(6), shareBps: 4_000, totalReceived: "0", totalShared: "0", createdTx: receipt.transactionHash,
      }],
      epochCount: 0, maxPool: String(2n * ETHER), sourceVerified: false,
      createdAt: Number(timestamp), createdTx: receipt.transactionHash,
      asOfBlock: String(await chain.client.getBlockNumber()), asOfTime: Number(await chain.now()),
    });
  });

  it("names the splitter of its issuer first, however many strangers create", async () => {
    const { address, receipt, splitter } = await world.open(policy, { fund: 0n, splitter: { beneficiary: chain.address(6), shareBps: 4_000 } });
    const { azara } = world;
    for (let share = 1; share <= 21; share++) await azara.call(9, azara.factory, factoryAbi, "createSplitter", [address, chain.address(9), share]);
    await world.index();
    const strangers = (await world.db.select().from(splitters).where(eq(splitters.distributor, address))).filter((row) => row.address !== splitter);
    expect(strangers).toHaveLength(21);
    const [busiest] = strangers;
    if (busiest === undefined) throw new Error("there are splitters");
    await chain.send(9, busiest.address, "0x", ETHER);
    await azara.call(9, busiest.address, splitterAbi, "release");

    const body = await read(address);
    expect(body.splitters.slice(0, 2)).toMatchObject([{ address: splitter, createdTx: receipt.transactionHash }, { address: busiest.address, totalReceived: String(ETHER) }]);
    expect(body.splitters).toHaveLength(20);
    expect(body.splitters.filter(({ createdTx }) => createdTx === body.createdTx)).toHaveLength(1);
  });

  it("adds up what came in, what was claimed and what waits, as the contract sees it", async () => {
    const { address, startAt } = await world.open(policy);
    await chain.wait(PERIOD);
    const result = await world.payOut(address, policy, { id: 1, start: startAt, pool: ETHER });
    const amount = await world.claim(address, 1, result, FIFTH);
    await chain.send(7, address, "0x", 5n);
    const { totals, epochCount } = await read(address);
    expect(totals).toEqual({
      received: String(ETHER + 5n), claimed: String(amount), waiting: String(result.total - amount), available: String(ETHER - result.total + 5n),
    });
    expect(epochCount).toBe(1);
    expect(BigInt(totals.waiting) + BigInt(totals.available)).toBe(await chain.client.getBalance({ address }));
  });

  it("adds up to the same while the indexer hasn't read a claim yet", async () => {
    const { address, startAt } = await world.open(policy);
    await chain.wait(PERIOD);
    const result = await world.payOut(address, policy, { id: 1, start: startAt, pool: ETHER });
    const { totals: before } = await read(address);
    const amount = await world.claim(address, 1, result, FIFTH);
    expect((await get(world.another({}), distributorResponse, `/v1/distributors/${address}`)).totals).toEqual(before);
    expect((await read(address)).totals).toEqual({ ...before, claimed: String(amount), waiting: String(result.total - amount) });
  });

  it("is read at the newest block when the RPC no longer knows the one of the indexer", async () => {
    const { address } = await world.open(policy);
    await world.index();
    const client = rpc((method, params) => {
      const isOld = method === "eth_call" && (params as unknown[])[1] !== "latest";
      return isOld ? Promise.reject(new Error("missing trie node")) : chain.client.request({ method, params } as never);
    });
    const { totals } = await get(world.another({ client }), distributorResponse, `/v1/distributors/${address}`);
    expect(totals).toEqual({ received: String(ETHER), claimed: "0", waiting: "0", available: String(ETHER) });
  });

  it("counts nothing twice when an epoch is proposed at that very moment", async () => {
    const { address, startAt } = await world.open(policy);
    await chain.wait(PERIOD);
    await world.index();
    let isProposed = false;
    let before: Promise<unknown> = Promise.resolve();
    // Answers one request after the other. The proposal comes right after the first.
    const client = rpc((method, params) => {
      const answer = before.then(async () => {
        const value: unknown = await chain.client.request({ method, params } as never);
        if (!isProposed) {
          isProposed = true;
          await world.propose(address, policy, { id: 1, start: startAt, pool: ETHER });
        }
        return value;
      });
      before = answer;
      return answer;
    });
    const { totals } = await get(world.another({ client }), distributorResponse, `/v1/distributors/${address}`);
    expect(isProposed).toBe(true);
    expect(totals).toEqual({ received: String(ETHER), claimed: "0", waiting: "0", available: String(ETHER) });
  });

  it("shows its profile, its next owner and that its source can be read", async () => {
    const { address } = await world.open(policy);
    await world.index();
    const values = { name: "Bakery", description: "", website: "https://bakery.example/", signer: chain.address(ISSUER), nonce: 7n, updatedAt: new Date(1_800_000_000_900) };
    await world.db.insert(profiles).values({ distributor: address, ...values });
    await world.db.update(sourceChecks).set({ state: "verified" }).where(eq(sourceChecks.address, address));
    await asIssuer(address, "transferOwnership", [chain.address(4)]);
    expect(await read(address)).toMatchObject({
      profile: { name: "Bakery", description: "", website: "https://bakery.example/", updatedAt: 1_800_000_000 }, profileNonce: "8",
      owner: chain.address(ISSUER), pendingOwner: chain.address(4), sourceVerified: true,
    });
    await world.azara.call(4, address, distributorAbi, "acceptOwnership");
    expect(await read(address)).toMatchObject({ owner: chain.address(4), pendingOwner: null });
  });

  it("answers NOT_FOUND for any other address", async () => {
    for (const address of [ZERO_ADDRESS, world.usd, world.azara.factory]) {
      expect(await readError(send(world.app, `/v1/distributors/${address}`))).toMatchObject({ status: 404, code: "DISTRIBUTOR_NOT_FOUND" });
    }
  });

  it("works with an asset that Azara does not support, but promises no payout", async () => {
    const token = await world.azara.deployToken("StagingToken");
    const { address } = await world.open(fixed({ asset: token }));
    await world.azara.mint(token, address, 5_000n);
    expect(await read(address)).toMatchObject({
      asset: { address: token, symbol: "StagingToken" }, maxPool: "0", totals: { available: "5000", received: "5000" }, nextEpoch: { pool: "0", belowMinimum: true },
    });
  });
});

describe("the next epoch", () => {
  it("is the running period, and then all periods that have ended", async () => {
    const { address, startAt } = await world.open(policy, { fund: 3n * ETHER });
    const next = async () => (await read(address)).nextEpoch;
    const running = {
      periodStart: Number(startAt), periodEnd: Number(startAt + PERIOD), periodsCovered: 1, minPool: "1000", belowMinimum: false, rolledOver: null,
    };
    expect(await next()).toEqual({ ...running, pool: String(2n * ETHER) }); // the most for one epoch
    await chain.wait(PERIOD);
    expect(await next()).toMatchObject(running);
    await chain.wait(2n * PERIOD);
    expect(await next()).toMatchObject({ periodStart: Number(startAt), periodEnd: Number(startAt + 3n * PERIOD), periodsCovered: 3 });
  });

  it("says that a period has joined the next one, until that is over too", async () => {
    const { address, startAt } = await world.open(policy);
    await chain.wait(PERIOD);
    await world.index();
    const next = async () => (await read(address)).nextEpoch;
    const change = (values: Partial<typeof epochJobs.$inferInsert>) => world.db.update(epochJobs).set(values).where(eq(epochJobs.distributor, address));
    // The publisher has found too little when the period ended. What came in later doesn't change that.
    await world.db.insert(epochJobs).values({ distributor: address, periodStart: startAt, periodEnd: startAt + PERIOD, state: "rolled_over" });
    expect(await next()).toMatchObject({ periodsCovered: 1, pool: String(ETHER), belowMinimum: false, rolledOver: "TOO_LITTLE" });
    await change({ lastErrorCode: "NO_RECIPIENTS" });
    expect(await next()).toMatchObject({ periodsCovered: 1, rolledOver: "NO_RECIPIENTS" });
    expect((await read(address)).hold).toBeNull();
    // With the next period, the publisher tries again.
    await chain.wait(PERIOD);
    expect(await next()).toMatchObject({ periodsCovered: 2, rolledOver: null });
    await change({ periodEnd: startAt + 2n * PERIOD });
    expect(await next()).toMatchObject({ periodsCovered: 2, rolledOver: "NO_RECIPIENTS" });
    await change({ state: "building" });
    expect(await next()).toMatchObject({ rolledOver: null });
    // Other operators make up their own minds.
    await change({ state: "rolled_over" });
    await asIssuer(address, "scheduleRoles", [chain.address(5), chain.address(6)]);
    await chain.wait(120);
    await asIssuer(address, "applyRoles");
    expect(await next()).toMatchObject({ rolledOver: null });
  });

  it("starts where the last one ended", async () => {
    const { address, startAt } = await world.open(policy);
    await chain.wait(PERIOD);
    await world.payOut(address, policy, { id: 1, start: startAt, pool: 1_000n });
    expect((await read(address)).nextEpoch).toMatchObject({ periodStart: Number(startAt + PERIOD), periodEnd: Number(startAt + 2n * PERIOD), periodsCovered: 1 });
  });

  it("follows new rules from the first period on for which they count", async () => {
    const quick = fixed({ periodSeconds: "60", minPool: String(5n * ETHER) });
    const { address, startAt } = await world.open(policy);
    await asIssuer(address, "schedulePolicy", [hashPolicy(quick)]);
    const effectiveAt = Number(await chain.now()) + 120;
    const unknown = await read(address);
    expect(unknown).toMatchObject({
      policy, pendingPolicy: { policyHash: hashPolicy(quick), effectiveAt, policy: null, recipients: { kind: "unknown" } },
      nextEpoch: { periodStart: Number(startAt), periodEnd: Number(startAt + PERIOD), belowMinimum: false },
    });

    // The second period begins after the change, so it needs the new rules, which nobody has uploaded yet.
    await chain.wait(PERIOD);
    await world.payOut(address, policy, { id: 1, start: startAt, pool: 1_000n });
    expect(await read(address)).toMatchObject({ policy, nextEpoch: null });
    await world.db.insert(policies).values({ hash: hashPolicy(quick), body: quick, canonical: canonicalizePolicy(quick) });
    await chain.wait(120);
    expect(await read(address)).toMatchObject({
      policyHash: hashPolicy(policy), pendingPolicy: { policy: quick, recipients: { kind: "fixed", count: 5 } },
      nextEpoch: { periodStart: Number(startAt + PERIOD), periodEnd: Number(startAt + PERIOD) + 120, periodsCovered: 2, minPool: String(5n * ETHER), belowMinimum: true },
    });
  });

  it("does not wait for a minimum that new rules are about to replace", async () => {
    const { address } = await world.open(fixed({ minPool: String(5n * ETHER) }));
    expect((await read(address)).nextEpoch).toMatchObject({ belowMinimum: true });
    await asIssuer(address, "schedulePolicy", [hashPolicy(policy)]);
    expect((await read(address)).nextEpoch).toMatchObject({ belowMinimum: false });
  });

  it("is unknown while the rules are", async () => {
    const { address } = await world.open(fixed({ minAmount: "3" }), { isUnknown: true });
    expect(await read(address)).toMatchObject({ policy: null, recipients: { kind: "unknown" }, nextEpoch: null, indexing: null });
  });
});

describe("what holds up the next epoch", () => {
  it("is shown for every reason, with the epoch that was cancelled", async () => {
    const { address, startAt } = await world.open(policy);
    await world.index();
    const job = { distributor: address, periodStart: startAt, state: "held" as const, epochId: 4 };
    await world.db.insert(epochJobs).values(job);
    const hold = async () => (await read(address)).hold;
    expect(await hold()).toBeNull(); // no reason was given
    for (const code of HOLD_CODES) {
      await world.db.update(epochJobs).set({ lastErrorCode: code }).where(eq(epochJobs.distributor, address));
      const epochId = code === "CANCELLED_BY_ISSUER" || code === "ATTESTER_REJECTED" ? 4 : null;
      expect(await hold()).toEqual({ code, periodStart: Number(startAt), epochId });
    }
    // Only the period that comes next can be held up, and only while the job is held.
    await world.db.update(epochJobs).set({ state: "building" }).where(eq(epochJobs.distributor, address));
    expect(await hold()).toBeNull();
    await world.db.update(epochJobs).set({ state: "held", periodStart: startAt - PERIOD }).where(eq(epochJobs.distributor, address));
    expect(await hold()).toBeNull();
  });

  it("is the stop of the issuer at once, although the publisher only notes it in its next round", async () => {
    // The first epoch of a distributor, as the publisher has left its job behind.
    const propose = async () => {
      const { address, startAt } = await world.open(policy);
      await chain.wait(PERIOD);
      await world.propose(address, policy, { id: 1, start: startAt, pool: ETHER });
      await world.index();
      await world.db.insert(epochJobs).values({ distributor: address, periodStart: startAt, periodEnd: startAt + PERIOD, state: "proposed", epochId: 1 });
      const setState = (state: "built" | "proposed" | "building") =>
        world.db.update(epochJobs).set({ state }).where(eq(epochJobs.distributor, address));
      return { address, startAt, setState, hold: async () => (await read(address)).hold };
    };
    const { address, startAt, setState, hold } = await propose();
    expect(await hold()).toBeNull();
    await asIssuer(address, "cancel", [1n]);
    for (const state of ["proposed", "built"] as const) {
      await setState(state);
      expect(await hold()).toEqual({ code: "CANCELLED_BY_ISSUER", periodStart: Number(startAt), epochId: 1 });
    }
    await setState("building"); // the issuer has asked for another one
    expect(await hold()).toBeNull();
    // What becomes of an epoch that the attester has refused is for the publisher to decide.
    const refused = await propose();
    await world.azara.call(ATTESTER, refused.address, distributorAbi, "cancel", [1n]);
    expect(await refused.hold()).toBeNull();
  });

  it("is not Azara's to say once the issuer has other operators", async () => {
    const { address, startAt } = await world.open(policy);
    await world.db.insert(epochJobs).values({ distributor: address, periodStart: startAt, state: "held", lastErrorCode: "POLICY_UNKNOWN" });
    await asIssuer(address, "scheduleRoles", [chain.address(5), chain.address(6)]);
    const effectiveAt = Number(await chain.now()) + 120;
    expect(await read(address)).toMatchObject({
      operators: { publisher: chain.address(1), azara: true }, hold: { code: "POLICY_UNKNOWN" },
      pendingOperators: { publisher: chain.address(5), attester: chain.address(6), effectiveAt },
    });
    await chain.wait(120);
    await asIssuer(address, "applyRoles");
    expect(await read(address)).toMatchObject({
      operators: { publisher: chain.address(5), attester: chain.address(6), azara: false, retired: false }, pendingOperators: null, hold: null,
    });
  });

  it("is not Azara's to say either once Azara has replaced its own operators", async () => {
    const { address, startAt } = await world.open(policy);
    await world.index();
    await world.db.insert(epochJobs).values({ distributor: address, periodStart: startAt, state: "held", lastErrorCode: "POLICY_UNKNOWN" });
    const { operators, hold } = await read(address);
    expect([operators.azara, operators.retired, hold?.code]).toEqual([true, false, "POLICY_UNKNOWN"]);
    // A stolen key means a new factory, because the operators of a factory never change.
    const newest = { address: `0x${"fa".repeat(20)}`, publisher: chain.address(5), attester: chain.address(2) } as const;
    const [older] = await world.db.select().from(factories).where(eq(factories.address, world.azara.factory));
    if (older === undefined) throw new Error("there is no factory");
    await world.db.insert(factories).values({ ...older, ...newest });
    const app = world.another({ config: { ...world.context.config, factory: newest.address } });
    const after = await get(app, distributorResponse, `/v1/distributors/${address}`);
    expect(after).toMatchObject({ operators: { azara: false, retired: true }, hold: null });
    await world.db.delete(factories).where(eq(factories.address, newest.address));
  });
});

describe("reading the history of a token", () => {
  it("shows how far it is, until it has caught up or has given up", async () => {
    const token: Address = `0x${"7e".repeat(20)}`;
    const { address } = await world.open(holders(token));
    await world.index();
    const stream = tokenStream(token);
    const { db } = world;
    await db.delete(chainCursors).where(eq(chainCursors.stream, stream));
    const indexing = async () => (await get(world.another({}), distributorResponse, `/v1/distributors/${address}`)).indexing;
    await storeHead(db, { number: 101_000n, timestamp: 1_900_000_000n }, { number: 101_000n, timestamp: 1_900_000_000n });
    expect(await indexing()).toEqual({ token, percent: 0 });
    await db.insert(chainCursors).values({ stream, startBlock: 1_000n, nextBlock: 1_000n });
    for (const [nextBlock, percent] of [[1_000n, 0], [43_999n, 42], [95_999n, 94]] as const) {
      await db.update(chainCursors).set({ nextBlock }).where(eq(chainCursors.stream, stream));
      expect(await indexing()).toEqual({ token, percent });
    }
    await db.update(chainCursors).set({ nextBlock: 96_001n }).where(eq(chainCursors.stream, stream));
    expect(await indexing()).toBeNull();
    await db.update(chainCursors).set({ nextBlock: 50_000n }).where(eq(chainCursors.stream, stream));
    await db.update(tokens).set({ status: "over_capacity" }).where(eq(tokens.address, token));
    expect(await indexing()).toBeNull();
  });
});

describe("an RPC that fails", () => {
  it("is no reason to invent an amount", async () => {
    const { address } = await world.open(policy);
    await world.index();
    const path = `/v1/distributors/${address}`;
    for (const client of [rpc(), rpc((method) => (method === "eth_call" ? Promise.resolve("0x") : chain.reader.request({ method } as never)))]) {
      expect(await readError(send(world.another({ client }), path))).toMatchObject({ status: 503, code: "UPSTREAM_UNAVAILABLE" });
    }
  });

  it("never keeps a visitor waiting", async () => {
    const { address } = await world.open(policy);
    await world.index();
    const startedAt = performance.now();
    const silent = rpc(() => new Promise(() => undefined));
    expect(await readError(send(world.another({ client: silent }), `/v1/distributors/${address}`))).toMatchObject({ status: 503, code: "UPSTREAM_UNAVAILABLE" });
    expect(performance.now() - startedAt).toBeLessThan(7_500); // the website waits for eight seconds
  });
});
