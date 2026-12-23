// What the first payout makes of things that others can do in the meantime. The contracts are real,
// and the test plays the publisher, the attester, the indexer, the API and the website.
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { distributors, epochs, outboxTxs, reviews } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { computeEpoch, hashPolicy, parsePolicy, proofFor, writeLedger, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, EpochResult, FixedPolicy, Hex, Policy } from "@azara/protocol";
import { distributorAbi, factoryAbi } from "@azara/protocol/abi";
import { asc } from "drizzle-orm";
import { createWalletClient, encodeFunctionData, http, parseEther } from "viem";
import type { ContractFunctionArgs } from "viem";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { Wallet } from "../acceptance/wallets.ts";
import { lowercase } from "../context.ts";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { deployFactory, deployTestAssets } from "../contracts/deploy.ts";
import { CANARY_VALUE } from "../gas.ts";
import { openTestOps } from "../testing/environment.ts";
import type { TestOps } from "../testing/environment.ts";
import { startServer } from "../testing/server.ts";
import type { TestServer } from "../testing/server.ts";
import { ETHER } from "../testing/setup.ts";
import type { Treasury } from "../treasury.ts";
import { createWallets, replaceTreasury } from "../wallets.ts";
import type { Wallets } from "../wallets.ts";
import { payFirstEpoch } from "./canary.ts";
import type { Canary } from "./canary.ts";
import type { Ops } from "./context.ts";
import { createOwn, payIn } from "./distributors.ts";
import { paceOf } from "./pace.ts";
import { explain, NeedsAgent } from "./steps.ts";
import type { Tools } from "./tools.ts";

const PATIENCE = { timeout: 30_000, interval: 50 };
const STRANGER = 7;

let database: TestDatabase;
let builds: ContractBuilds;
let chain: TestChain;
let api: TestServer;
let ops: TestOps;
let stop: AbortController;
let notes: string[];
let recomputed: bigint[];
let policy: FixedPolicy;
/** The epoch that can be claimed from. */
let open: { distributor: Address; id: bigint; result: EpochResult } | null;

beforeAll(async () => {
  builds = buildContracts();
  database = await createTestDatabase(inject("postgresPort"));
  api = await startServer(async ({ url = "" }, body) => {
    if (url === "/v1/policies") {
      policy = parsePolicy(JSON.parse(body)) as FixedPolicy;
      return { body: { policyHash: hashPolicy(policy) } };
    }
    const account = lowercase(url.split("/")[3] ?? "");
    return { body: { items: await claimableBy(account), nextCursor: null, asOfBlock: "1", asOfTime: 1 } };
  });
});
afterAll(async () => {
  api.stop();
  await database.drop();
});
beforeEach(async () => {
  const { app: { db } } = database;
  await database.attester.db.delete(reviews);
  for (const table of [epochs, distributors, outboxTxs]) await db.delete(table);
  chain = await startChain(Math.floor(Date.now() / 1_000));
  stop = new AbortController();
  [notes, recomputed, open] = [[], [], null];
  await chain.client.mine({ blocks: 60 }); // the fee of a new chain falls for a while
  ops = await launch(createWallets("rehearsal"));
});

/** With all of its contracts, and with money. */
async function launch(wallets: Wallets): Promise<TestOps> {
  const launched = openTestOps({ appEnv: "rehearsal", client: chain.reader, database: database.app, builds, doors: { api: api.url }, wallets });
  const { treasury, operators } = launched;
  for (const address of [treasury, operators.publisher, operators.attester]) await chain.client.setBalance({ address, value: ETHER });
  await launched.withTreasury(stop.signal, async (context) => {
    await deployFactory(context);
    await deployTestAssets(context);
  });
  return launched;
}
afterEach(() => {
  stop.abort(new Error("the test is over"));
  chain.stop();
});

const of = (address: Address) => ({ abi: distributorAbi, address }) as const;

/** What the API says about somebody who has not claimed yet. */
async function claimableBy(account: Address) {
  if (open === null) return [];
  const { distributor, id, result } = open;
  const payout = result.payouts.find((one) => one.account === account);
  if (payout === undefined || (await chain.reader.readContract({ ...of(distributor), functionName: "hasClaimed", args: [id, account] }))) return [];
  return [{
    distributor, distributorName: null, asset: { address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18 }, epochId: Number(id),
    status: "claimable", amount: String(payout.amount), claimableAt: 1, expiresAt: 2, proof: proofFor(result.tree, account), claim: null,
  }];
}

/** The call that claims for an account. Everybody can make it. */
function claimFor(account: Address): Hex {
  const payout = open?.result.payouts.find((one) => one.account === account);
  if (open === null || payout === undefined) throw new Error(`${account} has nothing to claim`);
  return encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [open.id, account, payout.amount, proofFor(open.result.tree, account)] });
}

/** Sends something as an operator, whose key only its own service has. */
async function act<Name extends "propose" | "attest" | "cancel">(
  from: Address, to: Address, functionName: Name, args: ContractFunctionArgs<typeof distributorAbi, "nonpayable", Name>,
): Promise<void> {
  const { client, url } = chain;
  await client.impersonateAccount({ address: from });
  const wallet = createWalletClient({ chain: client.chain, transport: http(url) });
  const data = encodeFunctionData({ abi: distributorAbi, functionName, args } as Parameters<typeof encodeFunctionData>[0]);
  const { status } = await client.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ account: from, to, data }), pollingInterval: 20 });
  if (status !== "success") throw new Error(`${functionName} failed`);
}

/** Computes and proposes the next epoch as the publisher does. */
async function propose(distributor: Address, epochId: bigint): Promise<EpochResult> {
  const { client } = chain;
  const [periodStart, pool, endBlock] = await Promise.all([
    client.readContract({ ...of(distributor), functionName: "nextPeriodStart" }),
    client.readContract({ ...of(distributor), functionName: "available" }),
    client.getBlockNumber(),
  ]);
  const common = { epochId, periodStart, periodEnd: periodStart + BigInt(policy.periodSeconds), startBlock: endBlock - 1n, endBlock, pool };
  const shares = policy.shares.map(({ account, share }) => ({ account, share: BigInt(share) }));
  const result = computeEpoch(writeLedger({ mode: "fixed-split", chainId: 46_630n, distributor, policyHash: hashPolicy(policy), minAmount: 0n, shares, ...common }));
  const { root, dataHash, total } = result;
  await act(ops.operators.publisher, distributor, "propose", [{ ...common, root, dataHash, total, recipients: result.payouts.length, dataURI: `${api.url}/1` }]);
  return result;
}

/** Cancels the first epoch as the attester, and writes down what the indexer and the attester know about it then. */
async function reject(distributor: Address, { root, dataHash, total }: EpochResult, ...failed: string[]): Promise<void> {
  await act(ops.operators.attester, distributor, "cancel", [1n]);
  const { publisher, attester } = ops.operators;
  const some = `0x${"11".repeat(32)}` as const;
  await ops.db.insert(distributors).values({
    address: distributor, factory: ops.config.factory, owner: ops.treasury, asset: ZERO_ADDRESS, publisher, attester, policyHash: hashPolicy(policy), reviewPeriod: 15n,
    claimWindow: 60n, roleDelay: 120n, staleAfter: 120n, startAt: 0n, nextPeriodStart: 0n, createdBlock: 1n, createdTx: some, createdTime: 0n,
  });
  await ops.db.insert(epochs).values({
    distributor, id: 1, publisher, status: "cancelled", cancelledAs: "attester", root, dataHash, policyHash: hashPolicy(policy), dataUri: "", pool: total, total, recipients: 3n,
    periodStart: 0n, periodEnd: 1n, startBlock: 0n, endBlock: 1n, proposedBlock: 2n, proposedAt: 0n, proposeTx: some,
  });
  const checks = ["A7", "A8", "A9"].map((id) => ({ id, passed: !failed.includes(id), detail: "" }));
  await database.attester.db.insert(reviews).values({ distributor, epochId: 1, dataHash, proposal: "", attempt: 1, verdict: "cancelled", checks, engineSha256: "" });
}

/** What a process does that works on the first payout. */
function start(claimOnSite: Tools["claimOnSite"], place: Ops = ops): Promise<Canary> {
  const paying = payFirstEpoch(place, {
    tools: { claimOnSite, recomputeOnSite: (_site, _distributor, epoch) => {
      recomputed.push(epoch);
      return Promise.resolve();
    } },
    pace: { canary: paceOf("rehearsal", null).canary, pollMs: 50 }, signal: stop.signal,
    note: (message) => {
      notes.push(message);
      return Promise.resolve();
    },
  });
  paying.catch(() => undefined); // it is awaited at the end
  return paying;
}

/** Every distributor of the Treasury, the oldest one first. */
async function created(): Promise<Address[]> {
  const events = await chain.client.getContractEvents({ abi: factoryAbi, address: ops.config.factory, eventName: "DistributorCreated", args: { owner: ops.treasury }, fromBlock: 0n });
  return events.map(({ args }) => lowercase(args.distributor ?? ""));
}

/** Waits until there are this many distributors and the newest one has its money. */
const untilPaid = (count: number) => vi.waitFor(async () => {
  const all = await created();
  expect(all).toHaveLength(count);
  const address = all.at(-1) ?? ZERO_ADDRESS;
  expect(await chain.client.getBalance({ address })).toBe(CANARY_VALUE);
  return address;
}, PATIENCE);

/** Starts the first payout, and returns once its distributor has the money. */
async function begin(claimOnSite: Tools["claimOnSite"], place?: Ops): Promise<{ distributor: Address; paying: Promise<Canary> }> {
  const paying = start(claimOnSite, place);
  return { distributor: await untilPaid(1), paying };
}

/** The publisher and the attester do their part, and the time for claims begins. */
async function openEpoch(distributor: Address, id: bigint): Promise<void> {
  await chain.wait(60);
  const result = await propose(distributor, id);
  await act(ops.operators.attester, distributor, "attest", [id, result.root, result.dataHash]);
  open = { distributor, id, result };
  await chain.wait(15);
}

/** What the page for claims does for one of the wallets. */
const claim: Tools["claimOnSite"] = async (_site, { account }, distributor) => {
  const wallet = new Wallet(account, { chainId: 46_630, client: chain.reader, signal: stop.signal, pollMs: 20, height: 0n });
  return (await wallet.send({ to: distributor, data: claimFor(lowercase(account.address)) })).transactionHash;
};

/** A website that breaks down after the first claim. */
function breaking(): Tools["claimOnSite"] {
  let claims = 0;
  return (...args) => (++claims > 1 ? Promise.reject(new Error("the website is away")) : claim(...args));
}

/** Lets the first payout stop in the middle, until the time for claims is over. */
async function claimOnlyOne(count: number, place?: Ops): Promise<Address> {
  const paying = start(breaking(), place);
  const distributor = await untilPaid(count);
  await openEpoch(distributor, 1n);
  await expect(paying).rejects.toThrow("the website is away");
  await chain.wait(paceOf("rehearsal", null).canary.claimWindow);
  expect(await chain.client.getBalance({ address: distributor })).toBe((2n * CANARY_VALUE) / 3n);
  return distributor;
}

/** For a process that dies between the creation of the second distributor and the payment into it. */
const dyingBeforePayment = (): Ops => ({
  ...ops,
  withTreasury: (signal, use) => ops.withTreasury(signal, ({ treasury, ...context }) => {
    const payment = `canary:0123456:2:${ops.treasury}:fund`;
    const send: Treasury["send"] = (intent) => (intent.purpose === payment ? Promise.reject(new Error("the process dies")) : treasury.send(intent));
    return use({ ...context, treasury: { ...treasury, send } });
  }),
});

/** What the Treasury has sent for its distributors, in that order. */
async function purposes(): Promise<string[]> {
  const rows = await ops.db.select().from(outboxTxs).orderBy(asc(outboxTxs.id));
  return rows.flatMap(({ purpose }) => (purpose.startsWith("canary") ? [purpose.replace(ops.treasury, "Treasury")] : []));
}

const untilNote = (note: string) => vi.waitFor(() => { expect(notes).toContain(note); }, PATIENCE);

it("goes on when somebody pays in, makes the attester stop an epoch over money, and claims for the wallets of Azara", async () => {
  const accounts = ops.wallets.slice(-3).map(({ address }) => lowercase(address)).sort();
  const [first, second, third] = accounts as [Address, Address, Address];
  const { distributor, paying } = await begin(async (_site, { account }) => {
    if (lowercase(account.address) === second) {
      // Somebody is faster, so the page has nothing to claim any more.
      await chain.send(STRANGER, distributor, claimFor(second));
      throw new Error("the site did not ask for a transaction");
    }
    await chain.send(STRANGER, distributor, claimFor(third));
    const wallet = new Wallet(account, { chainId: 46_630, client: chain.reader, signal: stop.signal, pollMs: 20, height: 0n });
    return (await wallet.send({ to: distributor, data: claimFor(first) })).transactionHash;
  });
  await chain.send(STRANGER, distributor, "0x", 3n);
  await chain.wait(60);
  const stopped = await propose(distributor, 1n);
  await untilNote("The attester is checking the first epoch.");
  await reject(distributor, stopped, "A8");
  await untilNote("The first epoch was stopped, and the publisher proposes the next one.");

  const result = await propose(distributor, 2n);
  await act(ops.operators.attester, distributor, "attest", [2n, result.root, result.dataHash]);
  await untilNote("The first epoch is in review. After that, its payouts are claimed through the website.");
  open = { distributor, id: 2n, result };
  await chain.wait(15);
  expect(await paying).toMatchObject({ distributor, epoch: 2n, root: result.root, total: CANARY_VALUE + 3n, claimedOnSite: 1 });
  expect(recomputed).toEqual([2n]);
  for (const account of accounts) expect(await chain.client.readContract({ ...of(distributor), functionName: "hasClaimed", args: [2n, account] })).toBe(true);
}, 120_000);

it("begins with a distributor of its own when there is a new factory, and with the same one otherwise", async () => {
  const wallets = createWallets("rehearsal");
  const timing = paceOf("rehearsal", null).canary;
  const found: Address[] = [];
  for (const given of [wallets, replaceTreasury(wallets)]) {
    const launched = await launch(given);
    const rules: Policy = {
      version: "azara-policy-1", chainId: "46630", asset: ZERO_ADDRESS, periodSeconds: "60", minPool: "1", minAmount: "0",
      mode: "fixed-split", shares: [{ account: launched.treasury, share: "1" }],
    };
    const create = () => launched.withTreasury(stop.signal, async ({ treasury }) => {
      const { address } = await createOwn(launched, treasury, { name: "canary", policy: rules, timing, signal: stop.signal });
      await payIn(treasury, "canary", address, 5n);
      return address;
    });
    const address = await create();
    expect(await create()).toBe(address);
    expect(await chain.client.readContract({ abi: factoryAbi, address: launched.config.factory, functionName: "isDistributor", args: [address] })).toBe(true);
    expect(await chain.client.getBalance({ address })).toBe(5n);
    found.push(address);
  }
  expect(new Set(found).size).toBe(2);
}, 120_000);

it("stops when the attester has found anything else wrong", async () => {
  const { distributor, paying } = await begin(() => Promise.reject(new Error("nobody may claim")));
  await chain.wait(60);
  await reject(distributor, await propose(distributor, 1n), "A8", "A9");
  await expect(paying).rejects.toThrow(`Epoch 1 of ${distributor} was cancelled by its attester.`);
  await expect(paying).rejects.toBeInstanceOf(NeedsAgent);
}, 120_000);

describe("an epoch that ended before everything was claimed", () => {
  it("is followed by one of another distributor, because too little is left for a second one", async () => {
    await claimOnlyOne(1);
    const again = start(claim);
    const second = await untilPaid(2);
    await openEpoch(second, 1n);
    expect(await again).toMatchObject({ distributor: second, epoch: 1n, total: CANARY_VALUE, claimedOnSite: 3 });
    // Nothing is left to do for the next process, and it finds that out by itself.
    expect(await start(claim)).toMatchObject({ distributor: second, epoch: 1n });
    expect(await purposes()).toEqual(["canary:0123456", "canary:0123456:2"].flatMap((name) => [`${name}:Treasury:create`, `${name}:Treasury:fund`]));
  }, 120_000);

  it("costs production the money for one more distributor, and never for a third one", async () => {
    const production: Ops = { ...ops, config: { ...ops.config, appEnv: "production" } };
    await claimOnlyOne(1, production);
    const second = await claimOnlyOne(2, production);
    const refused = start(claim, production);
    await expect(refused).rejects.toBeInstanceOf(NeedsAgent);
    await expect(refused).rejects.toThrow(`After a payment of 0.001 ETH into ${second}, another epoch opens there.`);
    expect(await created()).toHaveLength(2);
    expect(await purposes()).toEqual(["canary", "canary:2"].flatMap((name) => [`${name}:Treasury:create`, `${name}:Treasury:fund`]));

    // Somebody does that, and then everything goes on where it was.
    await chain.send(STRANGER, second, "0x", CANARY_VALUE / 3n);
    const paying = start(claim, production);
    await untilNote("Epoch 1 is over, and the next one has not opened yet.");
    await chain.send(STRANGER, second, encodeFunctionData({ abi: distributorAbi, functionName: "close", args: [1n] }));
    await openEpoch(second, 2n);
    expect(await paying).toMatchObject({ distributor: second, epoch: 2n, total: CANARY_VALUE, claimedOnSite: 3 });
    expect(await created()).toHaveLength(2);
  }, 120_000);

  it("needs an agent while the Treasury can't pay for all of another distributor, and creates none", async () => {
    await claimOnlyOne(1);
    const before = await purposes();
    await chain.client.setBalance({ address: ops.treasury, value: CANARY_VALUE });
    const refused = await start(claim).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(NeedsAgent);
    const [, missing = ""] = / The Treasury needs (0\.\d+) ETH more for another distributor\.$/.exec(explain(refused)) ?? [];
    expect(await created()).toHaveLength(1);
    expect(await purposes()).toEqual(before);

    // This much is enough. A process that dies after the creation leaves less than that, and then only the payment is missing.
    await chain.client.setBalance({ address: ops.treasury, value: CANARY_VALUE + parseEther(missing) });
    await expect(start(claim, dyingBeforePayment())).rejects.toThrow("the process dies");
    expect(await created()).toHaveLength(2);
    void start(claim);
    await untilPaid(2);
  }, 120_000);
});
