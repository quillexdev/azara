import { ATTESTER, DEPLOYER, ISSUER } from "@azara/chain/testing/azara";
import { createReader } from "@azara/chain/clients";
import { artifact, startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { epochJobs, profiles } from "@azara/db/schema";
import { hashPolicy, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi, factoryAbi } from "@azara/protocol/abi";
import { acceptedResponse, distributorResponse, SIGNATURE_TYPES, signatureDomain } from "@azara/protocol/api";
import { eq, inArray } from "drizzle-orm";
import { concatHex, encodeAbiParameters, parseEventLogs } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorld, ETHER, fixed, get, PERIOD, post, read, readError, rpc } from "../testing/world.ts";
import type { World } from "../testing/world.ts";

const STRANGER = 9;
const BUYER = 4;
const policy = fixed();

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

const soon = () => Math.floor(Date.now() / 1_000) + 300;
const bakery = { name: "Azara Bakery", description: "A tenth of every sale.", website: "https://bakery.example/about", nonce: "1" };

/** A new distributor of the issuer that the indexer has seen. */
async function open(): Promise<Address> {
  const { address } = await world.open(policy);
  await world.index();
  return address;
}

type Profile = typeof bakery & { deadline: number };

async function signProfile(from: number, address: Address, { nonce, deadline, ...texts }: Profile, chainId = 46_630): Promise<Hex> {
  return chain.account(from).signTypedData({
    domain: signatureDomain(chainId, address), types: SIGNATURE_TYPES, primaryType: "Profile", message: { ...texts, nonce: BigInt(nonce), deadline: BigInt(deadline) },
  });
}

/** Signs a profile and sends it. `sent` replaces parts of it after the signature. */
async function describeAs(from: number, address: Address, change: Partial<Profile> = {}, sent: object = {}, app = world.app) {
  const profile = { ...bakery, deadline: soon(), ...change };
  const signature = await signProfile(from, address, profile);
  return post(app, `/v1/distributors/${address}/profile`, { ...profile, signature, ...sent });
}

const profileOf = async (address: Address) => (await world.db.select().from(profiles).where(eq(profiles.distributor, address)))[0];

async function openWithWallet(signer: number): Promise<{ address: Address; wallet: Address }> {
  const { bytecode } = artifact("SigningWallet", "Wallets");
  const wallet = await chain.deploy(DEPLOYER, concatHex([bytecode, encodeAbiParameters([{ type: "address" }], [chain.address(signer)])]));
  const params = {
    owner: wallet, asset: ZERO_ADDRESS, reviewPeriod: 15n, claimWindow: 600n, startAt: await chain.now(), policyHash: hashPolicy(policy), salt: concatHex([wallet, `0x${"00".repeat(12)}`]),
  };
  const { logs } = await world.azara.call(ISSUER, world.azara.factory, factoryAbi, "createDistributor", [params]);
  const [created] = parseEventLogs({ abi: factoryAbi, eventName: "DistributorCreated", logs });
  if (created === undefined) throw new Error("no distributor was created");
  await world.index();
  return { address: created.args.distributor.toLowerCase() as Address, wallet };
}

describe("a profile", () => {
  it("is public once its owner has signed it, and can be replaced", async () => {
    const address = await open();
    const response = await describeAs(ISSUER, address);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await read(acceptedResponse, response)).toEqual({ ok: true });
    const seen = await get(world.app, distributorResponse, `/v1/distributors/${address}`);
    expect(seen).toMatchObject({ profile: { name: bakery.name, description: bakery.description, website: bakery.website }, profileNonce: "2" });
    expect(await profileOf(address)).toMatchObject({ signer: chain.address(ISSUER), nonce: 1n });

    await read(acceptedResponse, describeAs(ISSUER, address, { nonce: "2", name: "Café Ázara", description: "", website: "" }));
    expect(await profileOf(address)).toMatchObject({ name: "Café Ázara", description: "", website: null, nonce: 2n });
  });

  it("is signed only once", async () => {
    const address = await open();
    const profile = { ...bakery, deadline: soon() };
    const body = { ...profile, signature: await signProfile(ISSUER, address, profile) };
    const path = `/v1/distributors/${address}/profile`;
    await read(acceptedResponse, post(world.app, path, body));
    expect(await readError(post(world.app, path, body))).toMatchObject({ status: 403, code: "SIGNATURE_EXPIRED" });
    // Neither an old number nor one from the future.
    for (const nonce of ["0", "1", "3"]) expect(await readError(describeAs(ISSUER, address, { nonce }))).toMatchObject({ code: "SIGNATURE_EXPIRED" });
  });

  it("counts for ten minutes and no longer", async () => {
    const address = await open();
    const now = Math.floor(Date.now() / 1_000);
    expect(await readError(describeAs(ISSUER, address, { deadline: now - 1 }))).toMatchObject({ status: 403, code: "SIGNATURE_EXPIRED" });
    expect(await readError(describeAs(ISSUER, address, { deadline: now + 700 }))).toMatchObject({ status: 403, code: "SIGNATURE_EXPIRED" });
    // Whoever changes the time afterwards has a signature of nobody.
    expect(await readError(describeAs(ISSUER, address, { deadline: now - 1 }, { deadline: now + 300 }))).toMatchObject({ status: 403, code: "NOT_OWNER" });
    await read(acceptedResponse, describeAs(ISSUER, address, { deadline: now + 600 }));
  });

  it("has to come from the owner, as it was signed", async () => {
    const address = await open();
    const other = await open();
    const notOwner = { status: 403, code: "NOT_OWNER" };
    expect(await readError(describeAs(STRANGER, address))).toMatchObject(notOwner);
    expect(await readError(describeAs(ISSUER, address, {}, { name: "Another name" }))).toMatchObject(notOwner);
    const profile = { ...bakery, deadline: soon() };
    const path = `/v1/distributors/${address}/profile`;
    const forOther = await signProfile(ISSUER, other, profile);
    expect(await readError(post(world.app, path, { ...profile, signature: forOther }))).toMatchObject(notOwner);
    const forMainnet = await signProfile(ISSUER, address, profile, 4_663);
    expect(await readError(post(world.app, path, { ...profile, signature: forMainnet }))).toMatchObject(notOwner);
    for (const signature of ["0x00", `0x${"00".repeat(65)}`, `0x${"ff".repeat(65)}`, `0x${"ab".repeat(400)}`]) {
      expect(await readError(post(world.app, path, { ...profile, signature })), signature).toMatchObject({ status: 403, code: "SIGNATURE_INVALID" });
    }
    for (const signature of ["", "0x", "0x0", "hello"]) {
      expect(await readError(post(world.app, path, { ...profile, signature })), signature).toMatchObject({ status: 400, code: "BAD_REQUEST" });
    }
    expect(await profileOf(address)).toBeUndefined();
    expect(await readError(describeAs(ISSUER, world.usd))).toMatchObject({ status: 404, code: "DISTRIBUTOR_NOT_FOUND" });
  });

  it("belongs to the owner of this moment, also when the indexer has not noticed a change yet", async () => {
    const address = await open();
    await world.azara.call(ISSUER, address, distributorAbi, "transferOwnership", [chain.address(BUYER)]);
    // The next owner has no say before it has accepted.
    expect(await readError(describeAs(BUYER, address))).toMatchObject({ code: "NOT_OWNER" });
    await world.azara.call(BUYER, address, distributorAbi, "acceptOwnership");
    expect(await readError(describeAs(ISSUER, address))).toMatchObject({ code: "NOT_OWNER" });
    await read(acceptedResponse, describeAs(BUYER, address));
    expect(await profileOf(address)).toMatchObject({ signer: chain.address(BUYER) });
  });

  it("can be signed by the owner of a contract wallet", async () => {
    const { address, wallet } = await openWithWallet(ISSUER);
    expect(await readError(describeAs(STRANGER, address))).toMatchObject({ status: 403, code: "SIGNATURE_INVALID" });
    // The wallet's code reverts on this one.
    expect(await readError(describeAs(ISSUER, address, {}, { signature: "0x1234" }))).toMatchObject({ status: 403, code: "SIGNATURE_INVALID" });
    await read(acceptedResponse, describeAs(ISSUER, address));
    expect(await profileOf(address)).toMatchObject({ signer: wallet, nonce: 1n });
    expect(await readError(describeAs(ISSUER, address))).toMatchObject({ code: "SIGNATURE_EXPIRED" });
  });

  it("is stored once when several arrive at the same moment, whichever server they reach", async () => {
    const address = await open();
    const servers = [world.app, world.another({}), world.another({})];
    const names = Array.from({ length: 9 }, (_, i) => `Name ${i}`);
    const answers = await Promise.all(names.map((name, i) => describeAs(ISSUER, address, { name }, {}, servers[i % 3])));
    const accepted = names.filter((_, i) => answers[i]?.status === 200);
    expect(accepted).toHaveLength(1);
    for (const answer of answers.filter(({ status }) => status !== 200)) expect(await readError(answer)).toMatchObject({ code: "SIGNATURE_EXPIRED" });
    expect(await profileOf(address)).toMatchObject({ name: accepted[0], nonce: 1n });
  });

  it("shows no text that pretends to be something else", async () => {
    const address = await open();
    await read(acceptedResponse, describeAs(ISSUER, address, {
      name: "\u202eFake\u200b  Name\u0000", description: "First line\r\nsecond\tline \u2066x\u2069", website: "https://BAKERY.example/a b?c=<d>",
    }));
    expect(await profileOf(address)).toMatchObject({ name: "Fake Name", description: "First line second line x", website: "https://bakery.example/a%20b?c=%3Cd%3E" });

    const refused: Partial<Profile>[] = [
      { name: "" }, { name: "\u200b \u202e" }, { name: "x".repeat(41) }, { description: "x".repeat(281) },
      { website: "http://bakery.example" }, { website: "javascript:alert(1)" }, { website: "bakery.example" }, { website: "https://azara.example@bakery.example/" },
      { website: `https://bakery.example/${"x".repeat(200)}` },
    ];
    for (const change of refused) {
      expect(await readError(describeAs(ISSUER, address, { nonce: "2", ...change })), JSON.stringify(change)).toMatchObject({ status: 400, code: "BAD_REQUEST" });
    }
  });

  it("is not taken on trust while the chain is out of reach", async () => {
    const address = await open();
    const { address: ofWallet } = await openWithWallet(ISSUER);
    const down = world.another({ client: rpc(), strangers: rpc() });
    expect(await readError(describeAs(ISSUER, address, {}, {}, down))).toMatchObject({ status: 503, code: "UPSTREAM_UNAVAILABLE" });
    const halfDown = world.another({ strangers: rpc() });
    expect(await readError(describeAs(ISSUER, ofWallet, {}, {}, halfDown))).toMatchObject({ status: 503, code: "UPSTREAM_UNAVAILABLE" });
    expect(await profileOf(address)).toBeUndefined();
    expect(await profileOf(ofWallet)).toBeUndefined();
  });

  it("slows down no page while many of them are signed by the wrong person", async () => {
    const [address, other] = [await open(), await open()];
    // At the pace of staging and production.
    const [client, strangers] = [2, 3].map((requestsPerSecond) => createReader({ chainId: 46_630, urls: [chain.url], requestsPerSecond }));
    if (client === undefined || strangers === undefined) throw new Error("there are two of them");
    const app = world.another({ client, strangers });
    const wrong = Array.from({ length: 30 }, () => describeAs(STRANGER, address, {}, {}, app));
    const startedAt = performance.now();
    await get(app, distributorResponse, `/v1/distributors/${other}`);
    expect(performance.now() - startedAt).toBeLessThan(3_000);
    const codes = (await Promise.all(wrong.map((answer) => readError(answer)))).map(({ code }) => code);
    // One is being checked and ten wait. The others hear at once that they have to come again.
    expect(codes.filter((code) => code === "NOT_OWNER")).toHaveLength(11);
    expect(codes.filter((code) => code === "UPSTREAM_UNAVAILABLE")).toHaveLength(19);
  });
});

describe("proposing a stopped period again", () => {
  /** A distributor whose issuer has cancelled the first epoch, as the publisher leaves it behind. */
  async function stop(by = ISSUER) {
    const { address, startAt } = await world.open(policy);
    await chain.wait(PERIOD);
    await world.propose(address, policy, { id: 1, start: startAt, pool: ETHER });
    await world.azara.call(by, address, distributorAbi, "cancel", [1n]);
    await world.index();
    const job = { distributor: address, periodStart: startAt, periodEnd: startAt + PERIOD, state: "held" as const, epochId: 1, lastErrorCode: "CANCELLED_BY_ISSUER", lastError: "The issuer cancelled epoch 1." };
    await world.db.insert(epochJobs).values({ ...job, nextRunAt: new Date("2100-01-01") });
    return { address, periodStart: Number(startAt) };
  }

  async function retryAs(from: number, address: Address, message: { periodStart: number; nonce?: string; deadline?: number }, sent: object = {}) {
    const { periodStart, nonce = "1", deadline = soon() } = message;
    const signature = await chain.account(from).signTypedData({
      domain: signatureDomain(46_630, address), types: SIGNATURE_TYPES, primaryType: "Retry",
      message: { periodStart: BigInt(periodStart), nonce: BigInt(nonce), deadline: BigInt(deadline) },
    });
    return post(world.app, `/v1/distributors/${address}/retry`, { periodStart, nonce, deadline, signature, ...sent });
  }

  const jobOf = async (address: Address) => (await world.db.select().from(epochJobs).where(eq(epochJobs.distributor, address)))[0];
  const notAllowed = { status: 409, code: "RETRY_NOT_ALLOWED" };

  it("hands the period back to the publisher, once", async () => {
    const { address, periodStart } = await stop();
    expect(await get(world.app, distributorResponse, `/v1/distributors/${address}`)).toMatchObject({ hold: { code: "CANCELLED_BY_ISSUER", periodStart, epochId: 1 } });
    await read(acceptedResponse, retryAs(ISSUER, address, { periodStart }));
    const job = await jobOf(address);
    expect(job).toMatchObject({ state: "building", epochId: 1, lastErrorCode: null, lastError: null });
    expect(Math.abs((job?.nextRunAt.getTime() ?? 0) - Date.now())).toBeLessThan(10_000);
    expect(await get(world.another({}), distributorResponse, `/v1/distributors/${address}`)).toMatchObject({ hold: null });
    expect(await readError(retryAs(ISSUER, address, { periodStart }))).toMatchObject(notAllowed);
  });

  it("does so as well before the publisher has noted the stop, but only for what the issuer has stopped", async () => {
    const proposed = { state: "proposed" as const, dataHash: `0x${"11".repeat(32)}` as const, attempt: 3, lastErrorCode: null, lastError: null };
    const [{ address, periodStart }, refused] = [await stop(), await stop(ATTESTER)];
    await world.db.update(epochJobs).set(proposed).where(inArray(epochJobs.distributor, [address, refused.address]));
    await read(acceptedResponse, retryAs(ISSUER, address, { periodStart }));
    // The same as if it had been noted in between.
    expect(await jobOf(address)).toMatchObject({ state: "building", epochId: 1, periodEnd: null, dataHash: null, attempt: 0 });
    expect(await readError(retryAs(ISSUER, address, { periodStart }))).toMatchObject(notAllowed);
    expect(await readError(retryAs(ISSUER, refused.address, { periodStart: refused.periodStart }))).toMatchObject(notAllowed);
    expect(await jobOf(refused.address)).toMatchObject(proposed);
  });

  it("takes longer each time that the same period is stopped", async () => {
    const { address, periodStart } = await stop();
    const pauses: number[] = [];
    for (let id = 1; id <= 4; id++) {
      if (id > 1) {
        await world.propose(address, policy, { id, start: BigInt(periodStart), pool: ETHER });
        await world.azara.call(ISSUER, address, distributorAbi, "cancel", [BigInt(id)]);
        await world.index();
        await world.db.update(epochJobs).set({ state: "held", lastErrorCode: "CANCELLED_BY_ISSUER", epochId: id }).where(eq(epochJobs.distributor, address));
      }
      await read(acceptedResponse, retryAs(ISSUER, address, { periodStart, nonce: String(id) }));
      pauses.push(Math.max(0, ((await jobOf(address))?.nextRunAt.getTime() ?? 0) - Date.now()));
    }
    expect(pauses.map((pause) => Math.round(pause / 60_000))).toEqual([0, 1, 2, 4]);
  });

  it("is only for the period and the epoch that were stopped", async () => {
    const { address, periodStart } = await stop();
    expect(await readError(retryAs(ISSUER, address, { periodStart: periodStart + 3_600 }))).toMatchObject(notAllowed);
    expect(await readError(retryAs(ISSUER, address, { periodStart, nonce: "2" }))).toMatchObject(notAllowed);
    // The other reasons go away by themselves, or not at all.
    for (const lastErrorCode of ["ATTESTER_REJECTED", "POLICY_UNKNOWN", null]) {
      await world.db.update(epochJobs).set({ lastErrorCode }).where(eq(epochJobs.distributor, address));
      expect(await readError(retryAs(ISSUER, address, { periodStart }))).toMatchObject(notAllowed);
    }
    expect(await jobOf(address)).toMatchObject({ state: "held" });
    expect(await readError(retryAs(ISSUER, await open(), { periodStart }))).toMatchObject(notAllowed);
    expect(await readError(retryAs(ISSUER, world.usd, { periodStart }))).toMatchObject({ status: 404, code: "DISTRIBUTOR_NOT_FOUND" });
  });

  it("is for the owner to decide", async () => {
    const { address, periodStart } = await stop();
    const now = Math.floor(Date.now() / 1_000);
    expect(await readError(retryAs(STRANGER, address, { periodStart }))).toMatchObject({ status: 403, code: "NOT_OWNER" });
    expect(await readError(retryAs(ISSUER, address, { periodStart, deadline: now - 1 }))).toMatchObject({ code: "SIGNATURE_EXPIRED" });
    expect(await readError(retryAs(ISSUER, address, { periodStart, deadline: now + 9_000 }))).toMatchObject({ code: "SIGNATURE_EXPIRED" });
    expect(await readError(retryAs(ISSUER, address, { periodStart }, { signature: "0x00" }))).toMatchObject({ code: "SIGNATURE_INVALID" });
    await world.azara.call(ISSUER, address, distributorAbi, "transferOwnership", [chain.address(BUYER)]);
    await world.azara.call(BUYER, address, distributorAbi, "acceptOwnership");
    expect(await readError(retryAs(ISSUER, address, { periodStart }))).toMatchObject({ code: "NOT_OWNER" });
    expect(await jobOf(address)).toMatchObject({ state: "held" });
    await read(acceptedResponse, retryAs(BUYER, address, { periodStart }));
  });

  it("happens once when several requests arrive at the same moment", async () => {
    const { address, periodStart } = await stop();
    const answers = await Promise.all(Array.from({ length: 6 }, () => retryAs(ISSUER, address, { periodStart })));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    expect(await jobOf(address)).toMatchObject({ state: "building" });
  });
});
