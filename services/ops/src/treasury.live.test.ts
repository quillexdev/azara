import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { createOutboxStore } from "@azara/db";
import { outboxTxs } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { factoryAbi } from "@azara/protocol/abi";
import { eq, sql } from "drizzle-orm";
import { encodeFunctionData, toHex } from "viem";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { buildContracts } from "./contracts/build.ts";
import type { ContractBuilds } from "./contracts/build.ts";
import { deployFactory, deployTestAssets } from "./contracts/deploy.ts";
import { distributeGas, estimateFunding } from "./funding.ts";
import { operatorNeeds, readGasPrices } from "./gas.ts";
import { ETHER, lying, newAddress, setUpTreasury } from "./testing/setup.ts";
import type { SetupOptions, TestTreasury } from "./testing/setup.ts";
import { createdIn, purposesOf } from "./treasury.ts";

let chain: TestChain;
let database: TestDatabase;
let builds: ContractBuilds;

beforeAll(async () => {
  builds = buildContracts();
  [chain, database] = await Promise.all([startChain(), createTestDatabase(inject("postgresPort"))]);
  await chain.client.mine({ blocks: 60 }); // the fee of a new chain falls for a while, and the needs with it
});
afterAll(async () => {
  chain.stop();
  await database.drop();
});

const setUp = (options?: SetupOptions) => setUpTreasury({ chain, database: database.app, builds }, options);
const balanceOf = (address: Address) => chain.client.getBalance({ address });
const pay = (ops: TestTreasury, to: Address, value: bigint, purpose = `pay:${to}`) =>
  ops.open(({ treasury }) => treasury.send({ purpose, to, data: "0x", value }));

/** Makes a Treasury forget that it has sent something within the last week. */
const waitForAWeek = (ops: TestTreasury) =>
  database.app.db.update(outboxTxs).set({ sentAt: sql`now() - interval '8 days'` }).where(eq(outboxTxs.sender, ops.address));

/** A Treasury whose contracts all exist, as after step T4 of the launch. */
async function deployed(options?: SetupOptions): Promise<TestTreasury> {
  const ops = await setUp(options);
  await ops.open(async (context) => {
    await deployFactory(context);
    await deployTestAssets(context);
  });
  return ops;
}

describe("the Treasury", () => {
  it("sends nothing before the factory exists", async () => {
    const friend = newAddress();
    const ops = await setUp({ wallets: [friend] });
    await expect(pay(ops, friend, 1n)).rejects.toThrow("transaction 0 of the Treasury has to create AzaraFactory");
    await expect(ops.open(distributeGas)).rejects.toThrow("transaction 0 of the Treasury has to create AzaraFactory");
    expect(await ops.transactions()).toBe(0);
  });

  it("keeps the next transactions for the test tokens", async () => {
    const friend = newAddress();
    const ops = await setUp({ wallets: [friend] });
    await ops.open(deployFactory);
    await expect(pay(ops, friend, 1n)).rejects.toThrow("transaction 1 of the Treasury has to create StagingUSD");
    await ops.open(deployTestAssets);
    await pay(ops, friend, 1n, "later");
    expect(await balanceOf(friend)).toBe(1n);
  });

  it("pays nobody else than the wallets of its environment", async () => {
    const friend = newAddress();
    const ops = await deployed({ wallets: [friend] });
    await pay(ops, friend, ETHER);
    expect(await balanceOf(friend)).toBe(ETHER);
    const stranger = newAddress();
    await expect(pay(ops, stranger, 1n)).rejects.toThrow(`${stranger} is not a wallet of this environment`);
    expect(await balanceOf(stranger)).toBe(0n);
  });

  it("sends one after the other, also when it is asked for several at once", async () => {
    const friends = [newAddress(), newAddress(), newAddress()];
    const ops = await deployed({ wallets: friends });
    const sent = await ops.open(({ treasury }) =>
      Promise.all(friends.map((to, i) => treasury.send({ purpose: `gift:${to}`, to, data: "0x", value: BigInt(i + 1) }))),
    );
    expect(sent.map(({ nonce }) => nonce)).toEqual([4, 5, 6]);
    expect(await Promise.all(friends.map(balanceOf))).toEqual([1n, 2n, 3n]);
  });

  it("doesn't send along what an earlier run gave up", async () => {
    const [friend, other] = [newAddress(), newAddress()];
    const ops = await deployed({ wallets: [friend, other] });
    await createOutboxStore(database.app.db).enqueue(ops.address, { purpose: `pay:${friend}`, to: friend, data: "0x", value: 5n });
    await pay(ops, other, 1n);
    expect(await Promise.all([friend, other].map(balanceOf))).toEqual([0n, 1n]);
    // It goes out once somebody asks for it again, with the value that is wanted then.
    await pay(ops, friend, 2n);
    expect(await balanceOf(friend)).toBe(2n);
  });

  it("gives an operator no more than it needs in 30 days", async () => {
    const ops = await deployed();
    const { publisher } = operatorNeeds(await readGasPrices(chain.reader));
    await expect(pay(ops, ops.operators.publisher, 40n * publisher)).rejects.toThrow("would hold more than it needs in 30 days");
    await pay(ops, ops.operators.publisher, 20n * publisher);
    await expect(pay(ops, ops.operators.publisher, 20n * publisher, "again")).rejects.toThrow("would hold more than it needs in 30 days");
    expect(await balanceOf(ops.operators.publisher)).toBe(20n * publisher);
  });

  it("gives an operator no more than that within a week, however often its wallet is emptied", async () => {
    const ops = await deployed();
    const { publisher } = ops.operators;
    const { publisher: need } = operatorNeeds(await readGasPrices(chain.reader));
    await pay(ops, publisher, 20n * need);
    await chain.client.setBalance({ address: publisher, value: 0n });
    await expect(pay(ops, publisher, 20n * need, "again")).rejects.toThrow("would get gas for more than 30 days within a week");
    expect(await balanceOf(publisher)).toBe(0n);
    await waitForAWeek(ops);
    await pay(ops, publisher, 20n * need, "a week later");
    expect(await balanceOf(publisher)).toBe(20n * need);
  });

  it("funds a distributor of its own, but not one of somebody else", async () => {
    const ops = await deployed();
    const factory = ops.plan[0].address;
    const creationOf = async (owner: Address, salt: number): Promise<Hex> => {
      const params = {
        owner, asset: ZERO_ADDRESS, reviewPeriod: 60n, claimWindow: 600n, startAt: await chain.now(),
        policyHash: toHex(1, { size: 32 }), salt: toHex(salt, { size: 32 }),
      };
      return encodeFunctionData({ abi: factoryAbi, functionName: "createDistributor", args: [params] });
    };
    const addressFrom = async (hash: Hex): Promise<Address> => {
      const address = await createdIn(chain.reader, hash);
      if (address === null) throw new Error("no distributor was created");
      return address;
    };
    const create = async (name: string, owner: Address, salt: number) => {
      const data = await creationOf(owner, salt);
      return await addressFrom((await ops.open(({ treasury }) => treasury.send({ purpose: purposesOf(name).create, to: factory, data }))).hash);
    };
    const fund = (name: string, to: Address) => pay(ops, to, 5n, purposesOf(name).fund);

    const own = await create("own", ops.address, 1);
    await fund("own", own);
    expect(await balanceOf(own)).toBe(5n);
    const foreign = await create("foreign", newAddress(), 2);
    await expect(fund("foreign", foreign)).rejects.toThrow(`${foreign} belongs to somebody else`);

    // Anybody can create one in the name of the Treasury, with rules of their own.
    const other = await create("other", ops.address, 3);
    const imitation = await addressFrom((await chain.send(7, factory, await creationOf(ops.address, 4))).transactionHash);
    for (const name of ["other", "unknown"]) {
      await expect(fund(name, imitation), name).rejects.toThrow(`${imitation} was not created for this payment`);
    }
    await expect(pay(ops, other, 5n), "under another name").rejects.toThrow(`${other} was not created for this payment`);
    expect(await Promise.all([own, foreign, other, imitation].map(balanceOf))).toEqual([5n, 0n, 0n, 0n]);
  });
});

describe("distributeGas", () => {
  const share = (ops: TestTreasury) => ops.open(distributeGas);

  it("fills both operators for less than 30 days, and only when they run low", async () => {
    const ops = await deployed();
    const shares = await share(ops);
    expect(shares.map(({ operator, missing }) => [operator, missing])).toEqual([["publisher", 0n], ["attester", 0n]]);
    for (const { address, sent, needPerDay, hash } of shares) {
      expect(await balanceOf(address)).toBe(sent);
      expect(sent).toBe(25n * needPerDay);
      expect(hash).not.toBeNull();
    }
    expect(await ops.transactions()).toBe(6);

    expect((await share(ops)).map(({ sent }) => sent)).toEqual([0n, 0n]);
    expect(await ops.transactions()).toBe(6);

    const [first] = shares;
    if (first === undefined) throw new Error("nobody got anything");
    await chain.client.setBalance({ address: first.address, value: 6n * first.needPerDay });
    const [refused] = await share(ops);
    expect(refused).toMatchObject({ sent: 0n, isRefused: true });
    expect(refused?.missing).toBeGreaterThan(18n * first.needPerDay);
    await waitForAWeek(ops);
    const [topUp, other] = await share(ops);
    expect(topUp?.sent).toBeGreaterThan(18n * first.needPerDay);
    expect(other?.sent).toBe(0n);
  });

  it("pays once when it stopped before the transaction went out", async () => {
    const ops = await deployed();
    const dying = lying(chain.reader, {
      sendRawTransaction: () => Promise.reject(new Error("the connection broke")),
      getTransactionReceipt: () => Promise.reject(new Error("killed")),
    });
    await expect(ops.open(distributeGas, { client: dying })).rejects.toThrow("killed");
    const [waiting] = await createOutboxStore(database.app.db).open(ops.address);
    expect(waiting).toMatchObject({ status: "sent", to: ops.operators.publisher });

    const shares = await share(ops);
    expect(shares[0]).toMatchObject({ hash: waiting?.hash, sent: waiting?.value });
    expect(await balanceOf(ops.operators.publisher)).toBe(waiting?.value);
    expect(await ops.transactions()).toBe(6);
  });

  it("leaves what the Treasury has to keep for something else", async () => {
    const ops = await deployed();
    const { publisher } = operatorNeeds(await readGasPrices(chain.reader));
    await chain.client.setBalance({ address: ops.address, value: 20n * publisher });
    const [first] = await ops.open((context) => distributeGas({ ...context, keep: 15n * publisher }));
    expect(first?.sent).toBeLessThan(5n * publisher);
    expect(await balanceOf(ops.address)).toBeGreaterThan(15n * publisher);
  });

  it("says what is missing when the Treasury is nearly empty", async () => {
    const ops = await deployed();
    const { publisher } = operatorNeeds(await readGasPrices(chain.reader));
    await chain.client.setBalance({ address: ops.address, value: 10n * publisher });
    const [first, second] = await share(ops);
    expect(first?.sent).toBeGreaterThan(8n * publisher);
    expect(first?.missing).toBeGreaterThan(14n * publisher);
    expect(second).toMatchObject({ sent: 0n, hash: null });
    expect(second?.missing).toBeGreaterThan(0n);
  });
});

describe("estimateFunding", () => {
  it("covers three deployments, three test runs, 90 days of gas and the first payout", async () => {
    const ops = await setUp({ balance: 0n });
    const { config, operators, minter, address } = ops;
    const estimate = await estimateFunding({ client: chain.reader, config, builds, operators, minter, treasury: address });
    const { deploy, tests, reserve, canary, required, prices, balance } = estimate;
    expect(balance).toBe(0n);
    expect(deploy / prices.price).toBeGreaterThan(3n * 4_000_000n);
    expect(deploy + tests + reserve + canary).toBe(required);
    const needs = operatorNeeds(prices);
    const gas = 90n * (needs.publisher + needs.attester);
    expect(reserve).toBeGreaterThanOrEqual(gas);
    expect(reserve - gas, "what comes from rounding up").toBeLessThan(required / 10n);
  });

  it("counts the L1 share of every byte", async () => {
    // As on the real networks: bytes that can't be compressed cost more.
    const l1 = lying(chain.reader, {
      estimateGas: async (args) => {
        const data = (args as { data?: Hex }).data ?? "0x";
        const bytes = BigInt((data.length - 2) / 2);
        return (await chain.reader.estimateGas(args)) + (new Set(data.slice(2)).size > 2 ? 16n * bytes : 0n);
      },
    });
    const without = await readGasPrices(chain.reader);
    const withShare = await readGasPrices(l1);
    expect([without.l1GasPerByte, withShare.l1GasPerByte]).toEqual([0n, 16n]);
    expect(operatorNeeds(withShare).publisher).toBeGreaterThan((operatorNeeds(without).publisher * withShare.price) / without.price);
  });
});
