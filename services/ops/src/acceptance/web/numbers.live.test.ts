// The sums that W2 holds against the home page, on a chain where everything is known.
import type { ChainConfig } from "@azara/chain/config";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { deployAzara, ISSUER } from "@azara/chain/testing/azara";
import type { Azara } from "@azara/chain/testing/azara";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { proofFor, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { hideDistributors } from "../../hidden.ts";
import { createSum } from "./numbers.ts";

const PERIOD = 60n;
const REVIEW = 15n;
const CLAIM_WINDOW = 600n;
const POOL = 1_000n;
const POLICY = `0x${"01".repeat(32)}` as const;
const ALICE = 5;

let chain: TestChain;
let azara: Azara;
/** Azara has replaced this one. */
let older: Azara;
let database: TestDatabase;

beforeAll(async () => {
  [chain, database] = await Promise.all([startChain(), createTestDatabase(inject("postgresPort"))]);
  older = await deployAzara(chain);
  azara = await deployAzara(chain);
});
afterAll(async () => {
  chain.stop();
  await database.drop();
});

/** Creates a distributor and leaves its first epoch in review. It pays Alice a quarter, and somebody else the rest. */
async function startEpoch(asset: Address, factory = azara): Promise<{ address: Address; claim: () => Promise<unknown> }> {
  const startAt = await chain.now();
  const { address } = await factory.createDistributor({ policyHash: POLICY, startAt, asset, reviewPeriod: REVIEW, claimWindow: CLAIM_WINDOW });
  if (asset === ZERO_ADDRESS) await chain.send(ISSUER, address, "0x", POOL);
  else await azara.mint(asset, address, POOL);
  await chain.wait(PERIOD);
  const account = chain.address(ALICE);
  const shares = [{ account, share: 1n }, { account: chain.address(ALICE + 1), share: 3n }].sort((a, b) => (a.account < b.account ? -1 : 1));
  const epoch = await azara.propose(address, { epochId: 1n, policyHash: POLICY, periodStart: startAt, periodEnd: startAt + PERIOD, pool: POOL, shares });
  await azara.attest(address, 1n, epoch);
  return { address, claim: () => azara.call(ALICE, address, distributorAbi, "claim", [1n, account, POOL / 4n, proofFor(epoch.tree, account)]) };
}

it("adds up what everybody could claim, and leaves out what the website leaves out", async () => {
  const [dollar, unknown] = [await azara.deployToken("StagingUSD"), await azara.deployToken("StagingToken")];
  const config = { factory: azara.factory, olderFactories: [older.factory], assets: [ZERO_ADDRESS, dollar].map((address) => ({ address })) } as ChainConfig;
  const addUp = createSum({ client: chain.reader, config, database: database.app, signal: new AbortController().signal });
  const nothing = { distributors: 0, epochsOpened: 0, claimed: new Map() };
  expect(await addUp()).toEqual(nothing);

  const ether = await startEpoch(ZERO_ADDRESS);
  expect(await addUp()).toEqual({ ...nothing, distributors: 1 });
  // The first epoch opens while the second one is prepared.
  await startEpoch(dollar, older);
  expect(await addUp()).toEqual({ distributors: 2, epochsOpened: 1, claimed: new Map([[ZERO_ADDRESS, 0n]]) });
  await chain.wait(REVIEW);
  await ether.claim();
  const both = { distributors: 2, epochsOpened: 2, claimed: new Map([[ZERO_ADDRESS, POOL / 4n], [dollar, 0n]]) };
  expect(await addUp()).toEqual(both);

  // The website knows neither the name nor the decimals of this asset.
  const other = await startEpoch(unknown);
  await chain.wait(REVIEW);
  await other.claim();
  expect(await addUp()).toEqual(both);
  // An epoch has opened, also when it is long over.
  await chain.wait(CLAIM_WINDOW);
  expect(await addUp()).toEqual(both);
  await hideDistributors(database.app.db, [ether.address]);
  expect(await addUp()).toEqual({ distributors: 1, epochsOpened: 1, claimed: new Map([[dollar, 0n]]) });
});
