import { chainById } from "@azara/chain/clients";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import type { PublicClient } from "viem";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { deployFactory, deployTestAssets } from "../contracts/deploy.ts";
import { ETHER, log, lying, newAccount, newAddress, setUpTreasury } from "../testing/setup.ts";
import { HOLDER_POOL } from "./distributors.ts";
import { fundWallets } from "./funds.ts";
import { Wallet } from "./wallets.ts";

let chain: TestChain;
let database: TestDatabase;
let builds: ContractBuilds;

beforeAll(async () => {
  builds = buildContracts();
  [chain, database] = await Promise.all([startChain(), createTestDatabase(inject("postgresPort"))]);
  await chain.client.mine({ blocks: 200 }); // until gas can't get any cheaper, so that every need stays the same
});
afterAll(async () => {
  chain.stop();
  await database.drop();
});

const newLink = (client: PublicClient, signal: AbortSignal) => ({ chainId: 46_630, client, signal, pollMs: 20, height: 0n });

/** Five wallets without money. The first two of them create distributors. */
async function setUp() {
  const treasury = await setUpTreasury({ chain, database: database.app, builds });
  await treasury.open(async (context) => {
    await deployFactory(context);
    await deployTestAssets(context);
  });
  const { account, operators, config, transactions } = treasury;
  const accounts = Array.from({ length: 5 }, newAccount);
  const before = await transactions();
  return {
    accounts,
    /** What every run does first. Its RPC can misbehave, and it can be stopped. */
    fund: ({ client = chain.reader, signal = new AbortController().signal }: { client?: PublicClient; signal?: AbortSignal } = {}) => fundWallets(
      { account, operators, config, client, database: database.app, maxFee: ETHER, log, signal },
      accounts.map((wallet) => new Wallet(wallet, newLink(client, signal))), 2,
    ),
    balances: async () => {
      const [first = 0n, ...others] = await Promise.all(accounts.map(({ address }) => chain.client.getBalance({ address })));
      return { first, others };
    },
    /** How often the Treasury has paid them. */
    payments: async () => (await transactions()) - before,
  };
}

it("fills up every wallet to what a run may need, first with what the first one has too much", async () => {
  const { accounts: [bank, issuer], fund, balances, payments } = await setUp();
  if (bank === undefined || issuer === undefined) throw new Error("there are no wallets");
  const spend = () => new Wallet(issuer, newLink(chain.reader, new AbortController().signal)).send({ to: newAddress(), value: HOLDER_POOL });

  await fund();
  const full = await balances();
  const [ofIssuer = 0n, ofHolder = 0n, ...rest] = full.others;
  expect(rest).toEqual([ofHolder, ofHolder]);
  expect(ofHolder).toBeGreaterThan(0n);
  expect(ofIssuer - ofHolder).toBeGreaterThan(HOLDER_POOL);
  // It has paid for handing out the money, and gets that back with the next run.
  expect(full.first).toBeLessThan(ofIssuer);
  expect(await payments()).toBe(1);

  await spend();
  await fund();
  expect((await balances()).others).toEqual(full.others);
  expect(await payments()).toBe(2);

  await chain.client.setBalance({ address: bank.address, value: ETHER });
  await spend();
  await fund();
  expect((await balances()).others).toEqual(full.others);
  expect(await payments()).toBe(2);
});

it("pays once, wherever a run was killed", async () => {
  const whole = await setUp();
  await whole.fund();
  const { others } = await whole.balances();

  const onItsWay = await setUp();
  const silent = lying(chain.reader, {
    sendRawTransaction: () => Promise.reject(new Error("the connection broke")),
    getTransactionReceipt: () => Promise.reject(new Error("killed")),
  });
  await expect(onItsWay.fund({ client: silent })).rejects.toThrow("killed");
  await onItsWay.fund();
  expect((await onItsWay.balances()).others).toEqual(others);
  expect(await onItsWay.payments()).toBe(1);

  const arrived = await setUp();
  const run = new AbortController();
  const dying = lying(chain.reader, {
    estimateGas: (call) => {
      if (call.to !== chainById(46_630).contracts?.multicall3?.address) return chain.reader.estimateGas(call);
      run.abort(new Error("killed before anybody got a share"));
      return Promise.reject(new Error("the connection broke"));
    },
  });
  await expect(arrived.fund({ client: dying, signal: run.signal })).rejects.toThrow("killed before anybody got a share");
  expect(await arrived.payments()).toBe(1);
  await arrived.fund();
  expect((await arrived.balances()).others).toEqual(others);
  expect(await arrived.payments()).toBe(1);
});
