import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { createOutboxStore, writeSetting } from "@azara/db";
import { contractArtifacts } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import type { Address } from "@azara/protocol";
import { asc } from "drizzle-orm";
import { createWalletClient, erc20Abi, http } from "viem";
import { robinhoodTestnet } from "viem/chains";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { COMMIT, ETHER, lying, newAddress, setUpTreasury } from "../testing/setup.ts";
import type { SetupOptions, TestTreasury } from "../testing/setup.ts";
import { storeArtifacts } from "./artifacts.ts";
import { buildContracts, creationCode, expectedCode, loadBuilds } from "./build.ts";
import type { ContractBuilds } from "./build.ts";
import { checkFactory } from "./check.ts";
import { constructionOf, deployFactory, deployTestAssets } from "./deploy.ts";

let chain: TestChain;
let database: TestDatabase;
let builds: ContractBuilds;

beforeAll(async () => {
  builds = buildContracts();
  [chain, database] = await Promise.all([startChain(), createTestDatabase(inject("postgresPort"))]);
});
afterAll(async () => {
  chain.stop();
  await database.drop();
});

const setUp = (options?: SetupOptions) => setUpTreasury({ chain, database: database.app, builds }, options);
const codeAt = (address: Address) => chain.client.getCode({ address });
const check = ({ config, operators, address }: TestTreasury) =>
  checkFactory({ config, client: chain.reader, builds, operators, treasury: address });

/** Nothing was sent, and nothing is waiting to be sent. */
async function expectNothingSent({ transactions, plan, address }: TestTreasury, sentBefore = 0) {
  expect(await transactions()).toBe(sentBefore);
  expect(await createOutboxStore(database.app.db).open(address)).toEqual([]);
  expect((await createOutboxStore(database.app.db).find(plan[0].purpose))?.hash ?? null).toBeNull();
}

describe("a deployment", () => {
  it("puts every contract at the address that was announced, with the right values", async () => {
    const ops = await setUp();
    const { factory, testAssets } = await ops.open(async (context) => ({
      factory: await deployFactory(context), testAssets: await deployTestAssets(context),
    }));
    expect([factory, ...testAssets]).toMatchObject(ops.plan.map(({ name, address }) => ({ name, address, isNew: true })));
    expect(ops.plan.map(({ nonce }) => nonce)).toEqual([0, 1, 2, 3]);
    expect(await ops.transactions()).toBe(4);

    const checks = await check(ops);
    expect(checks.map(({ name }) => name)).toEqual([
      "address", "code", "publisher", "attester", "roleDelay", "staleAfter", "minReviewPeriod", "maxReviewPeriod", "minClaimWindow", "maxClaimWindow",
    ]);
    expect(checks.filter(({ passed }) => !passed)).toEqual([]);
    const decimals = await Promise.all(testAssets.map(({ address }) => chain.client.readContract({ abi: erc20Abi, address, functionName: "decimals" })));
    expect(decimals).toEqual([6, 18, 18]);
  });

  it("changes nothing when it runs twice", async () => {
    const ops = await setUp();
    const first = await ops.open(deployFactory);
    const second = await ops.open(deployFactory);
    expect(second).toEqual({ ...first, isNew: false });
    expect(await ops.transactions()).toBe(1);
  });

  it("recognises its contracts when the database was lost", async () => {
    const ops = await setUp();
    await ops.open(deployFactory);
    const empty = await createTestDatabase(inject("postgresPort"));
    try {
      const again = await ops.open(deployFactory, { database: empty.app });
      expect(again).toEqual({ name: "AzaraFactory", address: ops.plan[0].address, hash: null, isNew: false });
    } finally {
      await empty.drop();
    }
    expect(await ops.transactions()).toBe(1);
  });

  it("happens once when two processes start it at the same moment", async () => {
    const ops = await setUp();
    const results = await Promise.all([ops.open(deployFactory), ops.open(deployFactory)]);
    expect(results.map(({ isNew }) => isNew).sort()).toEqual([false, true]);
    expect(results[0].hash).toBe(results[1].hash);
    expect(await ops.transactions()).toBe(1);
  });

  it("finishes with the same transaction after a crash between signing and sending", async () => {
    const ops = await setUp();
    const dying = lying(chain.reader, {
      sendRawTransaction: () => Promise.reject(new Error("the connection broke")),
      getTransactionReceipt: () => Promise.reject(new Error("killed")),
    });
    await expect(ops.open(deployFactory, { client: dying })).rejects.toThrow("killed");
    const signed = await createOutboxStore(database.app.db).find(ops.plan[0].purpose);
    expect(signed).toMatchObject({ status: "sent", nonce: 0 });
    expect(await ops.transactions()).toBe(0);

    const { hash, isNew } = await ops.open(deployFactory);
    expect({ hash, isNew }).toEqual({ hash: signed?.hash, isNew: true });
    expect(await ops.transactions()).toBe(1);
    expect((await check(ops)).every(({ passed }) => passed)).toBe(true);
  });

  it("finishes with the same transaction after a crash right after sending", async () => {
    const ops = await setUp();
    const dying = lying(chain.reader, { getTransactionReceipt: () => Promise.reject(new Error("killed")) });
    await expect(ops.open(deployFactory, { client: dying })).rejects.toThrow("killed");
    expect(await ops.transactions()).toBe(1);

    const signed = await createOutboxStore(database.app.db).find(ops.plan[0].purpose);
    expect(await ops.open(deployFactory)).toMatchObject({ hash: signed?.hash, isNew: true });
    expect(await ops.transactions()).toBe(1);
  });

  it("goes on with the test tokens where a crash stopped it", async () => {
    const ops = await setUp();
    await ops.open(deployFactory);
    let sent = 0;
    const dying = lying(chain.reader, {
      sendRawTransaction: (args) => (++sent === 2 ? Promise.reject(new Error("the connection broke")) : chain.reader.sendRawTransaction(args)),
      getTransactionReceipt: (args) => (sent === 2 ? Promise.reject(new Error("killed")) : chain.reader.getTransactionReceipt(args)),
    });
    await expect(ops.open(deployTestAssets, { client: dying })).rejects.toThrow("killed");
    expect((await ops.open(deployTestAssets)).map(({ isNew }) => isNew)).toEqual([false, true, true]);
    expect(await ops.transactions()).toBe(4);
    expect(await Promise.all(ops.plan.map(({ address }) => codeAt(address)))).not.toContain(undefined);
  });

  it("uses the newest build when an older one was queued but never signed", async () => {
    const ops = await setUp();
    const old = creationCode(builds.contracts.StagingUSD, [newAddress()]);
    await createOutboxStore(database.app.db).enqueue(ops.address, { purpose: ops.plan[0].purpose, to: null, data: old });
    await ops.open(deployFactory);
    expect((await check(ops)).every(({ passed }) => passed)).toBe(true);
    expect(await ops.transactions()).toBe(1);
  });
});

describe("the factory is not deployed", () => {
  it("on another chain", async () => {
    const ops = await setUp();
    const client = lying(chain.reader, { getChainId: () => Promise.resolve(1) });
    await expect(ops.open(deployFactory, { client })).rejects.toThrow("the RPC is on chain 1, not 46630");
    await expectNothingSent(ops);
  });

  it("when one wallet would propose and confirm", async () => {
    const same = newAddress();
    const ops = await setUp({ operators: () => ({ publisher: same, attester: same }) });
    await expect(ops.open(deployFactory)).rejects.toThrow("two different wallets");
    await expectNothingSent(ops);
  });

  it("when the Treasury would be an operator", async () => {
    const ops = await setUp({ operators: (treasury) => ({ publisher: newAddress(), attester: treasury }) });
    await expect(ops.open(deployFactory)).rejects.toThrow("the Treasury can't be an operator");
    await expectNothingSent(ops);
  });

  it("when the announced address belongs to another Treasury", async () => {
    const ops = await setUp({ config: { factory: newAddress() } });
    await expect(ops.open(deployFactory)).rejects.toThrow("but this Treasury creates its factory at");
    await expectNothingSent(ops);
  });

  it("when the Treasury has sent something before", async () => {
    const ops = await setUp();
    const wallet = createWalletClient({ account: ops.account, chain: robinhoodTestnet, transport: http(chain.url) });
    await chain.client.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to: newAddress(), value: 1n }) });
    await expect(ops.open(deployFactory)).rejects.toThrow(`has to be transaction 0 of ${ops.address}, which has sent 1 so far`);
    await expectNothingSent(ops, 1);
  });

  it("when a transaction of the Treasury is still waiting", async () => {
    const ops = await setUp();
    const client = lying(chain.reader, {
      getTransactionCount: (args) => (args.blockTag === "pending" ? Promise.resolve(1) : chain.reader.getTransactionCount(args)),
    });
    await expect(ops.open(deployFactory, { client })).rejects.toThrow("which has sent 1 so far");
    await expectNothingSent(ops);
  });

  it("when there is other code at its address", async () => {
    const ops = await setUp();
    await chain.client.setCode({ address: ops.plan[0].address, bytecode: "0x6001" });
    await expect(ops.open(deployFactory)).rejects.toThrow(`there is already code at ${ops.plan[0].address}`);
    await expectNothingSent(ops);
    expect((await check(ops)).filter(({ passed }) => passed).map(({ name }) => name)).toEqual(["address"]);
  });

  it("when the trial run leaves other code", async () => {
    const ops = await setUp();
    const client = lying(chain.reader, { call: () => Promise.resolve({ data: "0x6001" }) });
    await expect(ops.open(deployFactory, { client })).rejects.toThrow("did not leave the code that was built");
    await expectNothingSent(ops);
  });

  it("when the Treasury can't pay for the worst case", async () => {
    const ops = await setUp({ balance: ETHER / 1_000n });
    await expect(ops.open(deployFactory)).rejects.toThrow("holds only");
    await expectNothingSent(ops);
  });
});

describe("mainnet", () => {
  // The private chain answers as if it were mainnet, so that the limits of production are tried too.
  const setUpProduction = () => setUp({ appEnv: "production", config: { chainId: 4663 } });
  const mainnet = () => lying(chain.reader, { getChainId: () => Promise.resolve(4663) });
  const setPeer = (passed: boolean, commit: string, env: "staging" | "production" = "staging") =>
    writeSetting(database.app.db, "peer", {
      env, commit, siteOpen: true, steps: [], funding: null, gate: { passed, checkedAt: 1, items: [] }, receivedAt: 1,
    });

  it("stays closed until the gate has passed for the same commit", async () => {
    const ops = await setUpProduction();
    await expect(ops.open(deployFactory, { client: mainnet() })).rejects.toThrow("the mainnet gate has not passed");
    await setPeer(false, COMMIT);
    await expect(ops.open(deployFactory, { client: mainnet() })).rejects.toThrow("the mainnet gate has not passed");
    await setPeer(true, COMMIT, "production");
    await expect(ops.open(deployFactory, { client: mainnet() })).rejects.toThrow("the mainnet gate has not passed");
    await setPeer(true, "f".repeat(40));
    await expect(ops.open(deployFactory, { client: mainnet() })).rejects.toThrow("the mainnet gate passed for ffff");
    await expectNothingSent(ops);

    await setPeer(true, COMMIT);
    expect(await ops.open(deployFactory, { client: mainnet() })).toMatchObject({ isNew: true, address: ops.plan[0].address });
    const checks = await check(ops);
    expect(checks.filter(({ passed }) => !passed)).toEqual([]);
    expect(checks).toContainEqual({ name: "roleDelay", passed: true, detail: "604800" });
  });

  it("gets no test tokens", async () => {
    const ops = await setUpProduction();
    expect(ops.plan).toHaveLength(1);
    expect(await ops.open(deployTestAssets, { client: mainnet() })).toEqual([]);
    expect(await ops.transactions()).toBe(0);
  });
});

describe("the test tokens", () => {
  it("wait for the factory", async () => {
    const ops = await setUp();
    await expect(ops.open(deployTestAssets)).rejects.toThrow("StagingUSD has to be transaction 1");
    await expectNothingSent(ops);
  });

  it("are not deployed when the settings announce another address", async () => {
    const elsewhere = newAddress();
    const asset = { address: elsewhere, symbol: "StagingUSD", name: "Staging USD", decimals: 6, maxPool: 1n };
    const ops = await setUp({ config: { assets: [asset] } });
    await ops.open(deployFactory);
    await expect(ops.open(deployTestAssets)).rejects.toThrow(`SUPPORTED_ASSETS has StagingUSD at ${elsewhere}`);
    expect(await ops.transactions()).toBe(1);
  });
});

describe("the build", () => {
  it("is what the indexer hands in, and only the newest one", async () => {
    await storeArtifacts(database.app.db, builds, "0".repeat(40));
    await storeArtifacts(database.app.db, builds, COMMIT);
    const rows = await database.app.db.select().from(contractArtifacts).orderBy(asc(contractArtifacts.name));
    expect(rows.map(({ name, commit }) => [name, commit])).toEqual([["AzaraDistributor", COMMIT], ["AzaraFactory", COMMIT], ["RevenueSplitter", COMMIT]]);
    expect(rows[1]).toMatchObject({ bytecode: builds.contracts.AzaraFactory.bytecode, standardJson: builds.contracts.AzaraFactory.standardJson });
    expect(loadBuilds()).toEqual(builds);
  });

  it("comes out the same when somebody compiles the published source", () => {
    const compiler = path.join(homedir(), ".local/share/svm/0.8.30/solc-0.8.30");
    expect(builds.compiler).toBe("v0.8.30+commit.73712a01");
    for (const name of ["AzaraFactory", "AzaraDistributor", "RevenueSplitter", "StagingUSD", "StagingToken"] as const) {
      const { standardJson, source, bytecode, runtimeCode } = builds.contracts[name];
      const input = standardJson as { settings: Record<string, unknown> };
      input.settings.outputSelection = { "*": { "*": ["evm.bytecode.object", "evm.deployedBytecode.object"] } };
      const output = JSON.parse(execFileSync(compiler, ["--standard-json"], { input: JSON.stringify(input), encoding: "utf8", maxBuffer: 1 << 28 })) as {
        contracts: Record<string, Record<string, { evm: Record<"bytecode" | "deployedBytecode", { object: string }> }>>;
      };
      const [file = "", contract = ""] = source.split(":");
      const evm = output.contracts[file]?.[contract]?.evm;
      expect(`0x${evm?.bytecode.object ?? ""}`).toBe(bytecode);
      expect(`0x${evm?.deployedBytecode.object ?? ""}`).toBe(runtimeCode);
    }
  });

  it("refuses values that the contract doesn't have", () => {
    const { immutables } = constructionOf("AzaraFactory", { appEnv: "staging", operators: { publisher: newAddress(), attester: newAddress() }, minter: null });
    expect(() => expectedCode(builds.contracts.AzaraFactory, { ...immutables, admin: 1n })).toThrow("other immutable values than expected: admin");
    const { publisher, ...rest } = immutables;
    expect(publisher).toBeDefined();
    expect(() => expectedCode(builds.contracts.AzaraFactory, rest)).toThrow("other immutable values than expected: publisher");
  });
});
