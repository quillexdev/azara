// Both real environments are open for weeks before anything is deployed on their chain.
import { LIMITS } from "@azara/chain/testing/azara";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { deleteSetting, writeSetting } from "@azara/db";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { accountPayoutsResponse, configResponse, distributorsResponse, statsResponse } from "@azara/protocol/api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storeHead } from "../../../indexer/src/contracts.ts";
import { createWorld, ETHER, get, readError, rpc, send } from "../testing/world.ts";
import type { World } from "../testing/world.ts";

const NOWHERE: Address = `0x${"fa".repeat(20)}`;
const LATER: Address = `0x${"1a".repeat(20)}`;

let chain: TestChain;
let world: World;

beforeAll(async () => {
  chain = await startChain();
  world = await createWorld(chain, { config: { factory: NOWHERE } });
  world.config.assets.push({ address: LATER, symbol: "LATER", name: "Not deployed yet", decimals: 18, maxPool: ETHER });
});
afterAll(async () => {
  await world.database.drop();
  chain.stop();
});

describe("before the contracts exist", () => {
  it("the settings say so, and hold the limits that will apply", async () => {
    const config = await get(world.app, configResponse, "/v1/config");
    expect(config).toMatchObject({
      env: "rehearsal", chainId: 46_630, factory: NOWHERE, contractsReady: false, siteOpen: true, notice: null, operators: null, explorerUrl: null, periods: [60, 3_600],
      version: "1.0.0", commit: world.context.commit,
    });
    expect(config.limits).toEqual({
      ...Object.fromEntries(Object.entries(LIMITS).map(([name, value]) => [name, Number(value)])),
      startRange: 2_678_400, maxShares: 500, maxExcluded: 200, maxTransfers: 500_000, maxRecipients: 100_000,
    });
  });

  it("every list is empty", async () => {
    const { app } = world;
    const empty = { items: [], nextCursor: null, asOfBlock: "0", asOfTime: 0 };
    expect(await get(app, distributorsResponse, "/v1/distributors")).toEqual(empty);
    expect(await get(app, distributorsResponse, "/v1/distributors?sort=claimed&q=azara")).toEqual(empty);
    expect(await get(app, accountPayoutsResponse, `/v1/accounts/${chain.address(5)}/payouts`)).toEqual(empty);
    expect(await get(app, statsResponse, "/v1/stats")).toEqual({
      distributors: 0, epochsOpened: 0, claimed: [], latestOpenEpoch: null, asOfBlock: "0", asOfTime: 0,
    });
    expect(await readError(send(app, `/v1/distributors/${NOWHERE}`))).toMatchObject({ status: 404, code: "DISTRIBUTOR_NOT_FOUND" });
  });

  it("answers name the newest block, as soon as the indexer has seen one", async () => {
    await storeHead(world.db, { number: 120n, timestamp: 1_900_000_000n }, { number: 100n, timestamp: 1_899_999_000n });
    expect(await get(world.app, distributorsResponse, "/v1/distributors")).toMatchObject({ items: [], asOfBlock: "120", asOfTime: 1_900_000_000 });
  });

  it("an asset is listed once its contract is there", async () => {
    const symbols = async (app = world.app) => (await get(app, configResponse, "/v1/config")).assets.map(({ symbol }) => symbol);
    expect(await symbols()).toEqual(["ETH", "StagingUSD"]);
    await chain.client.setCode({ address: LATER, bytecode: "0x00" });
    expect(await symbols()).toEqual(["ETH", "StagingUSD"]); // asked a moment ago
    expect(await symbols(world.another({}))).toEqual(["ETH", "StagingUSD", "LATER"]);
  });

  it("an RPC that is down hides only what it cannot confirm", async () => {
    const config = await get(world.another({ client: rpc() }), configResponse, "/v1/config");
    expect(config.assets).toEqual([{ address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18, maxPool: String(2n * ETHER) }]);
  });

  it("the settings hold what everybody has to know at the moment", async () => {
    const notice = { text: "Claims are open again.", since: 1_798_000_000 };
    await writeSetting(world.db, "notice", notice);
    expect((await get(world.app, configResponse, "/v1/config")).notice).toEqual(notice);
    await deleteSetting(world.db, "notice");
    expect((await get(world.app, configResponse, "/v1/config")).notice).toBeNull();
  });

  it("production keeps its website closed and has its own limits", async () => {
    const production = world.another({ config: { ...world.config, appEnv: "production" } });
    const config = await get(production, configResponse, "/v1/config");
    expect(config).toMatchObject({ env: "production", siteOpen: false });
    expect(config.limits.minReviewPeriod).toBeGreaterThan(Number(LIMITS.minReviewPeriod));
  });
});
