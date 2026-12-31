import { DEPLOYER, ISSUER } from "@azara/chain/testing/azara";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { writeSetting } from "@azara/db";
import { epochs, ledgers, policies, profiles } from "@azara/db/schema";
import { canonicalizePolicy, hashPolicy, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { distributorResponse, distributorsResponse, fundingsResponse, statsResponse } from "@azara/protocol/api";
import type { DistributorsResponse } from "@azara/protocol/api";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorld, ETHER, fixed, get, getPages, holders, PERIOD, readError, send } from "../testing/world.ts";
import type { World } from "../testing/world.ts";

const OTHER_ISSUER = 4;
const DOLLAR = 1_000_000n;

let chain: TestChain;
let world: World;
let token: Address;
/** In the order in which they were created. */
let bakery: Address;
let dollars: Address;
let club: Address;
let secret: Address;
/** Pays out a token that Azara doesn't support. */
let foreign: Address;
let claimedEther = 0n;
let claimedDollars = 0n;

beforeAll(async () => {
  chain = await startChain();
  world = await createWorld(chain);
  const { azara, db, usd } = world;
  token = await azara.deployToken("StagingToken");
  const policy = fixed();
  const usdPolicy = fixed({ asset: usd });

  const first = await world.open(policy, { claimWindow: 100_000n });
  bakery = first.address;
  const second = await world.open(usdPolicy, { claimWindow: 200_000n, fund: 1_000n * DOLLAR });
  dollars = second.address;
  club = (await world.open(holders(token))).address;
  secret = (await world.open(fixed({ minPool: "7" }), { isUnknown: true, owner: OTHER_ISSUER })).address;
  foreign = (await world.open(fixed({ asset: token }))).address;
  await chain.wait(PERIOD);

  // A third of 1 ETH is more of what one epoch may pay out than a third of 1,000 dollars.
  const ether = await world.payOut(bakery, policy, { id: 1, start: first.startAt, pool: ETHER });
  claimedEther = await world.claim(bakery, 1, ether, "0x0000000000000000000000000000000000000005");
  const usdEpoch = await world.payOut(dollars, usdPolicy, { id: 1, start: second.startAt, pool: 1_000n * DOLLAR });
  claimedDollars = await world.claim(dollars, 1, usdEpoch, "0x0000000000000000000000000000000000000005");
  await world.index();
  const signer = chain.address(ISSUER);
  await db.insert(profiles).values([
    { distributor: bakery, name: "Azara Bakery", signer, nonce: 1n },
    { distributor: club, name: "100% Fair_Club \\o/", signer, nonce: 1n },
  ]);
});
afterAll(async () => {
  await world.database.drop();
  chain.stop();
});

const list = (query = "", app = world.app) => get(app, distributorsResponse, `/v1/distributors${query}`);
const addresses = ({ items }: DistributorsResponse) => items.map(({ address }) => address);
const openedAt = async (distributor: Address) =>
  (await world.db.query.epochs.findFirst({ where: (epoch) => eq(epoch.distributor, distributor) }))?.claimableAt ?? null;
/** Ties are broken by the address, like everywhere. */
const falling = (...some: Address[]) => some.sort((a, b) => (a < b ? 1 : -1));

describe("the directory", () => {
  it("shows the newest first, and leaves out what Azara does not support", async () => {
    const page = await list();
    expect(addresses(page)).toEqual([secret, club, dollars, bakery]);
    expect(page.nextCursor).toBeNull();
    const { latestTime } = await chain.now().then((time) => ({ latestTime: Number(time) }));
    expect(page.asOfTime).toBe(latestTime);

    const start = page.items[3]?.createdAt ?? 0;
    expect(page.items[3]).toEqual({
      address: bakery, name: "Azara Bakery", asset: { address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18 },
      recipients: { kind: "fixed", count: 5 }, claimed: String(claimedEther),
      lastEpoch: { id: 1, status: "open", periodEnd: expect.any(Number) as number },
      nextPeriodEnd: expect.any(Number) as number, createdAt: start,
    });
    // The first period has been paid out, so the second one is running.
    expect(page.items[3]?.nextPeriodEnd).toBe((page.items[3]?.lastEpoch?.periodEnd ?? 0) + Number(PERIOD));
    expect(page.items[1]).toMatchObject({
      name: "100% Fair_Club \\o/", claimed: "0", lastEpoch: null,
      recipients: { kind: "holders", token: { address: token, symbol: "StagingToken", name: "Staging Token", decimals: 18 } },
    });
    expect(page.items[0]).toMatchObject({ name: null, recipients: { kind: "unknown" }, nextPeriodEnd: null });
  });

  it("can put the most claimed first, whatever the asset", async () => {
    expect(addresses(await list("?sort=claimed"))).toEqual([bakery, dollars, ...falling(secret, club)]);
  });

  it("comes in pages that fit together, in both orders", async () => {
    for (const sort of ["recent", "claimed"]) {
      const whole = await list(`?sort=${sort}`);
      const pages = await getPages(world.app, distributorsResponse, `/v1/distributors?sort=${sort}&limit=1`);
      expect(pages).toHaveLength(4);
      expect(pages.flat()).toEqual(whole.items);
    }
    for (const cursor of ["x", "W10", Buffer.from('["1"]').toString("base64url"), Buffer.from('["-1","0x"]').toString("base64url")]) {
      expect(await readError(send(world.app, `/v1/distributors?cursor=${cursor}`))).toMatchObject({
        status: 400, code: "BAD_REQUEST", message: "cursor: use the nextCursor of the page before",
      });
    }
  });

  it("can be searched for names, symbols and addresses", async () => {
    const find = async (text: string) => addresses(await list(`?q=${encodeURIComponent(text)}`));
    expect(await find("bAKEr")).toEqual([bakery]);
    expect(await find("  azara \u200b bakery ")).toEqual([bakery]);
    // These mean something in SQL, and nothing here.
    for (const text of ["%", "_", "\\", "0% fair"]) expect(await find(text)).toEqual([club]);
    expect(await find("'; drop table profiles; --")).toEqual([]);
    expect(await find("stagingtok")).toEqual([club]);
    expect(await find("usd")).toEqual([dollars]);
    expect(await find("eth")).toEqual([secret, club, bakery]);
    expect(await find(bakery.toUpperCase().replace("0X", "0x"))).toEqual([bakery]);
    expect(await find(dollars.slice(0, 12))).toEqual([dollars]);
    expect(await find(token.slice(0, 20))).toEqual([club]);
    expect(await find(chain.address(OTHER_ISSUER))).toEqual([secret]);
    // The middle of an address is no search.
    expect(await find(bakery.slice(10, 20))).toEqual([]);
    for (const nothing of ["", " ", "\u0000"]) expect(await find(nothing)).toHaveLength(4);
  });

  it("goes by new rules as soon as they count, also in a search", async () => {
    const other = await createWorld(chain);
    try {
      const policy = fixed();
      const { address, startAt } = await other.open(policy);
      const coin = await other.azara.deployToken("StagingToken");
      const next = holders(coin);
      await other.db.insert(policies).values({ hash: hashPolicy(next), body: next, canonical: canonicalizePolicy(next) });
      await other.azara.call(ISSUER, address, distributorAbi, "schedulePolicy", [hashPolicy(next)]);
      const see = async () => {
        await other.index();
        const [all, found, page] = [
          await list("", other.app), await list(`?q=${coin}`, other.app), await get(other.another({}), distributorResponse, `/v1/distributors/${address}`),
        ];
        return { shown: all.items[0]?.recipients.kind, found: addresses(found), recipients: page.recipients.kind, pending: page.pendingPolicy?.recipients.kind };
      };
      expect(await see()).toEqual({ shown: "fixed", found: [], recipients: "fixed", pending: "holders" });
      // The next period begins after the change, but the contract only takes the new rules over with its epoch.
      await chain.wait(PERIOD);
      await other.payOut(address, policy, { id: 1, start: startAt, pool: 1_000n });
      expect(await see()).toEqual({ shown: "holders", found: [address], recipients: "fixed", pending: "holders" });
    } finally {
      await other.database.drop();
    }
  });

  it("can be narrowed down to an asset or an owner", async () => {
    expect(addresses(await list(`?asset=${ZERO_ADDRESS}`))).toEqual([secret, club, bakery]);
    expect(addresses(await list(`?asset=${world.usd}&q=${chain.address(ISSUER)}`))).toEqual([dollars]);
    expect(addresses(await list(`?asset=${token}`))).toEqual([]);
    // An owner has to find all of them.
    expect(addresses(await list(`?owner=${chain.address(ISSUER)}`))).toEqual([foreign, club, dollars, bakery]);
    expect(addresses(await list(`?owner=${chain.address(OTHER_ISSUER).toUpperCase().replace("0X", "0x")}`))).toEqual([secret]);
  });

  it("and the statistics leave out what was hidden, by the environment or by a setting", async () => {
    await writeSetting(world.db, "hidden_distributors", { addresses: [bakery] });
    const app = world.another({ hidden: [secret] });
    expect(addresses(await list("", app))).toEqual([club, dollars]);
    expect(addresses(await list(`?owner=${chain.address(ISSUER)}`, app))).toEqual([foreign, club, dollars, bakery]);
    const stats = await get(app, statsResponse, "/v1/stats");
    expect(stats).toMatchObject({ distributors: 2, epochsOpened: 1, latestOpenEpoch: { distributor: dollars, epochId: 1 } });
    expect(stats.claimed).toEqual([{ asset: expect.objectContaining({ address: world.usd }) as object, amount: String(claimedDollars) }]);
    await writeSetting(world.db, "hidden_distributors", { addresses: [] });
  });
});

describe("the statistics", () => {
  it("add up everything that was opened and claimed", async () => {
    expect(await get(world.app, statsResponse, "/v1/stats")).toMatchObject({
      distributors: 4,
      epochsOpened: 2,
      claimed: [
        { asset: { address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18 }, amount: String(claimedEther) },
        { asset: { address: world.usd, symbol: "StagingUSD", name: "Staging USD", decimals: 6 }, amount: String(claimedDollars) },
      ],
      latestOpenEpoch: { distributor: dollars, epochId: 1, claimableAt: Number(await openedAt(dollars)) },
    });
  });

  it("name the epoch that opened last, whichever was proposed first", async () => {
    const latest = async () => (await get(world.app, statsResponse, "/v1/stats")).latestOpenEpoch;
    const [earlier, later] = [await openedAt(bakery), await openedAt(dollars)];
    expect(await latest()).toEqual({ distributor: dollars, epochId: 1, claimableAt: Number(later) });
    // Every issuer sets the time for the review, so an epoch can overtake one that was proposed before it.
    const change = (claimableAt: bigint | null) => world.db.update(epochs).set({ claimableAt }).where(eq(epochs.distributor, bakery));
    await change((later ?? 0n) + 1n);
    expect(await latest()).toEqual({ distributor: bakery, epochId: 1, claimableAt: Number(later) + 1 });
    await change(earlier);
  });

  it("name an epoch to draw only while it is open and its ledger is there", async () => {
    const { db } = world;
    const latest = async () => (await get(world.app, statsResponse, "/v1/stats")).latestOpenEpoch;
    const rows = await db.select().from(ledgers);
    const [newest] = await db.query.epochs.findMany({ where: (epoch) => eq(epoch.distributor, dollars) });
    const lost = rows.find(({ dataHash }) => dataHash === newest?.dataHash);
    if (lost === undefined) throw new Error("the ledger was stored");
    await db.delete(ledgers).where(eq(ledgers.dataHash, lost.dataHash));
    expect(await latest()).toMatchObject({ distributor: bakery, epochId: 1 });
    await db.insert(ledgers).values(lost);

    const { stats, ends } = { stats: await latest(), ends: 100_000 };
    expect(stats).toMatchObject({ distributor: dollars, epochId: 1 });
    await chain.wait(ends);
    await world.index();
    expect(await latest()).toMatchObject({ distributor: dollars, epochId: 1 });
    await chain.wait(ends);
    await world.index();
    expect(await latest()).toBeNull();
    expect(await get(world.app, statsResponse, "/v1/stats")).toMatchObject({ epochsOpened: 2 });
  });
});

describe("the funds that came in", () => {
  it("are listed with the splitter that sent them, the newest first", async () => {
    const beneficiary = chain.address(6);
    const { address, splitter } = await world.open(fixed({ asset: world.usd }), { splitter: { beneficiary, shareBps: 2_500 }, fund: 0n });
    if (splitter === null) throw new Error("there is a splitter");
    const { azara, usd } = world;
    await azara.mint(usd, address, 5n);
    await azara.mint(usd, splitter, 1_000n);
    const release = [{ type: "function", name: "release", stateMutability: "nonpayable", inputs: [], outputs: [] }] as const;
    const receipt = await azara.call(8, splitter, release, "release");
    await azara.mint(usd, chain.address(DEPLOYER), 70n);
    await azara.transfer(DEPLOYER, usd, address, 70n);
    await world.index();

    const path = `/v1/distributors/${address}/fundings`;
    const { items } = await get(world.app, fundingsResponse, path);
    expect(items).toMatchObject([
      { from: chain.address(DEPLOYER), amount: "70", splitter: null },
      { from: splitter, amount: "250", splitter: { address: splitter, shareBps: 2_500 }, txHash: receipt.transactionHash, blockNumber: String(receipt.blockNumber) },
      { from: ZERO_ADDRESS, amount: "5", splitter: null },
    ]);
    expect((await getPages(world.app, fundingsResponse, `${path}?limit=2`)).map((page) => page.length)).toEqual([2, 1]);
  });

  it("belong to a distributor that exists", async () => {
    expect(await readError(send(world.app, `/v1/distributors/${token}/fundings`))).toMatchObject({ status: 404, code: "DISTRIBUTOR_NOT_FOUND" });
  });
});
