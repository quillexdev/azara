import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { deployFactory, deployTestAssets } from "../contracts/deploy.ts";
import { ETHER, log, newAccount, newAddress, setUpTreasury } from "../testing/setup.ts";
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

it("fills up every wallet to what a run may need, first with what the first one has too much", async () => {
  const { signal } = new AbortController();
  const treasury = await setUpTreasury({ chain, database: database.app, builds });
  await treasury.open(async (context) => {
    await deployFactory(context);
    await deployTestAssets(context);
  });
  const wallets = Array.from({ length: 5 }, () => new Wallet(newAccount(), { chainId: 46_630, client: chain.reader, signal, pollMs: 20, height: 0n }));
  const [bank, issuer] = wallets;
  if (bank === undefined || issuer === undefined) throw new Error("there are no wallets");
  const { account, operators, config } = treasury;
  const fund = () => fundWallets({ account, operators, config, client: chain.reader, database: database.app, maxFee: ETHER, log, signal }, wallets, 2);
  const balances = async () => {
    const [first, ...others] = await Promise.all(wallets.map(({ address }) => chain.client.getBalance({ address })));
    return { first: first ?? 0n, others };
  };
  const spend = () => issuer.send({ to: newAddress(), value: HOLDER_POOL });

  await fund();
  const full = await balances();
  const [ofIssuer = 0n, ofHolder = 0n, ...rest] = full.others;
  expect(rest).toEqual([ofHolder, ofHolder]);
  expect(ofHolder).toBeGreaterThan(0n);
  expect(ofIssuer - ofHolder).toBeGreaterThan(HOLDER_POOL);
  // It has paid for handing out the money, and gets that back with the next run.
  expect(full.first).toBeLessThan(ofIssuer);

  const sent = await treasury.transactions();
  await spend();
  await fund();
  expect((await balances()).others).toEqual(full.others);
  expect(await treasury.transactions()).toBe(sent + 1);

  await chain.client.setBalance({ address: bank.address, value: ETHER });
  await spend();
  await fund();
  expect((await balances()).others).toEqual(full.others);
  expect(await treasury.transactions()).toBe(sent + 1);
});
