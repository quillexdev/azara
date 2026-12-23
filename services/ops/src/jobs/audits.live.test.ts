// What compares Azara's own records with the contracts: `drift-check` looks at the database,
// `recompute-audit` at the ledgers that the API hands out, and `compare-engines` at a single one.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { ATTESTER, deployAzara, ISSUER, PUBLISHER } from "@azara/chain/testing/azara";
import type { Azara } from "@azara/chain/testing/azara";
import { chainHead, distributors, epochs, ledgers, opsRuns } from "@azara/db/schema";
import { createTestDatabase } from "@azara/db/testing";
import type { TestDatabase } from "@azara/db/testing";
import { proofFor, toJson, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { buildContracts } from "../contracts/build.ts";
import type { ContractBuilds } from "../contracts/build.ts";
import { compareEngines } from "../engines.ts";
import { openTestOps } from "../testing/environment.ts";
import type { TestOps } from "../testing/environment.ts";
import { startServer } from "../testing/server.ts";
import type { Answer, TestServer } from "../testing/server.ts";
import { COMMIT, newAddress } from "../testing/setup.ts";
import { createDriftCheck } from "./drift-check.ts";
import { createRecomputeAudit } from "./recompute-audit.ts";
import { runOnce } from "./runs.ts";
import type { Job } from "./runs.ts";

const HASH: Hex = `0x${"11".repeat(32)}`;
const POOL = 1_000n;
const { signal } = new AbortController();

let chain: TestChain;
let database: TestDatabase;
let builds: ContractBuilds;
let azara: Azara;
let api: TestServer;
let answer: (path: string) => Answer;
let ops: TestOps;
/** The first has an open epoch that one of two recipients has claimed from. The second is new. */
let paying: Address;
let quiet: Address;
let epoch: Awaited<ReturnType<Azara["propose"]>>;
let period: { periodStart: bigint; periodEnd: bigint };
let claimed: bigint;

beforeAll(async () => {
  builds = buildContracts();
  [chain, database] = await Promise.all([startChain(), createTestDatabase(inject("postgresPort"))]);
  azara = await deployAzara(chain);
  api = await startServer(({ url = "" }) => answer(url));

  const startAt = (await chain.now()) - 100n;
  period = { periodStart: startAt, periodEnd: startAt + 60n };
  ({ address: paying } = await azara.createDistributor({ policyHash: HASH, startAt }));
  ({ address: quiet } = await azara.createDistributor({ policyHash: HASH, startAt }));
  await chain.send(ISSUER, paying, "0x", POOL);
  const shares = [newAddress(), newAddress()].sort().map((account, i) => ({ account, share: BigInt(2 * i + 1) }));
  epoch = await azara.propose(paying, { epochId: 1n, policyHash: HASH, ...period, pool: POOL, shares });
  await azara.attest(paying, 1n, epoch);
  await chain.wait(20);
  const [payout] = epoch.payouts;
  if (payout === undefined) throw new Error("nobody gets anything");
  await azara.call(ISSUER, paying, distributorAbi, "claim", [1n, payout.account, payout.amount, proofFor(epoch.tree, payout.account)]);
  claimed = payout.amount;
});
afterAll(async () => {
  api.stop();
  chain.stop();
  await database.drop();
});

/** Leaves in the database what the indexer would have read. */
beforeEach(async () => {
  ops = {
    ...openTestOps({ appEnv: "rehearsal", client: chain.reader, database: database.app, builds, doors: { api: api.url } }),
    operators: { publisher: chain.address(PUBLISHER), attester: chain.address(ATTESTER) },
  };
  answer = () => ({ body: epoch.ledger });
  const { db } = ops;
  for (const table of [chainHead, epochs, distributors]) await db.delete(table);
  const { number: block, timestamp } = await chain.client.getBlock();
  await db.insert(chainHead).values({ latestBlock: block, latestTime: timestamp, safeBlock: block, safeTime: timestamp });
  const [publisher, attester] = [chain.address(PUBLISHER), chain.address(ATTESTER)];
  await db.insert(distributors).values([paying, quiet].map((address) => ({
    address, factory: azara.factory, owner: chain.address(ISSUER), asset: ZERO_ADDRESS, publisher, attester, policyHash: HASH, reviewPeriod: 15n, claimWindow: 600n,
    roleDelay: 120n, staleAfter: 120n, startAt: period.periodStart, nextPeriodStart: address === paying ? period.periodEnd : period.periodStart,
    epochCount: address === paying ? 1 : 0, createdBlock: 2n, createdTx: HASH, createdTime: 0n,
  })));
  await db.insert(epochs).values({
    distributor: paying, id: 1, publisher, status: "review", root: epoch.root, dataHash: epoch.dataHash, policyHash: HASH, dataUri: "", pool: POOL, total: epoch.total,
    claimed, claimedCount: 1, recipients: 2n, ...period, startBlock: 1n, endBlock: 2n, proposedBlock: 5n, proposedAt: 0n, claimableAt: 1n, expiresAt: 2n, proposeTx: HASH,
  });
});

describe("the comparison of the database with the contracts", () => {
  const check = () => createDriftCheck(ops).run(signal);

  it("finds nothing when both say the same", async () => {
    const { number: block } = await chain.client.getBlock();
    expect(await check()).toEqual({ passed: true, summary: { block, distributors: 2, epochs: 1, epochsCompared: 1, goOnAfter: null, differences: [] } });
    expect(ops.alarms).toEqual([]);
  });

  it("raises an alarm about a difference that stays", async () => {
    await ops.db.update(epochs).set({ claimed: claimed + 1n });
    await ops.db.update(distributors).set({ epochCount: 2 });
    const outcome = await check();
    expect(outcome?.passed).toBe(false);
    expect(outcome?.summary.differences).toEqual(expect.arrayContaining([
      { distributor: paying, field: "epochCount", database: "2", chain: "1" },
      { distributor: quiet, field: "epochCount", database: "2", chain: "0" },
      { distributor: paying, field: "reserved", database: String(epoch.total - claimed - 1n), chain: String(epoch.total - claimed) },
      { distributor: paying, field: "claimed in epoch 1", database: String(claimed + 1n), chain: String(claimed) },
    ]));
    expect(outcome?.summary.differences).toHaveLength(4);
    expect(ops.alarms).toEqual([{ code: "DRIFT", message: expect.stringContaining("in the database and") as string }]);
  });

  it("covers everything else that a page shows about a distributor", async () => {
    const [stranger, other]: [Address, Hex] = [newAddress(), `0x${"22".repeat(32)}`];
    const changed = { owner: stranger, pendingOwner: stranger, publisher: stranger, attester: stranger, policyHash: other, nextPeriodStart: 7n };
    await ops.db.update(distributors).set(changed).where(eq(distributors.address, quiet));
    const outcome = await check();
    expect(outcome?.summary.differences).toEqual(expect.arrayContaining([
      { distributor: quiet, field: "owner", database: stranger, chain: chain.address(ISSUER) },
      { distributor: quiet, field: "pendingOwner", database: stranger, chain: ZERO_ADDRESS },
      { distributor: quiet, field: "publisher", database: stranger, chain: chain.address(PUBLISHER) },
      { distributor: quiet, field: "attester", database: stranger, chain: chain.address(ATTESTER) },
      { distributor: quiet, field: "policyHash", database: other, chain: HASH },
      { distributor: quiet, field: "nextPeriodStart", database: "7", chain: String(period.periodStart) },
    ]));
    expect(outcome?.summary.differences).toHaveLength(6);
  });

  it("looks again before it says anything, because the indexer may be in the middle of a block", async () => {
    await ops.db.update(epochs).set({ claimed: 0n });
    const checking = check();
    setTimeout(() => void ops.db.update(epochs).set({ claimed }).execute(), 1_000);
    expect(await checking).toMatchObject({ passed: true, summary: { differences: [] } });
    expect(ops.alarms).toEqual([]);
  });

  it("does not ask about a distributor that did not exist yet in the newest known block", async () => {
    await ops.db.update(distributors).set({ createdBlock: 1_000_000n, epochCount: 7 });
    await ops.db.delete(epochs);
    expect(await check()).toMatchObject({ passed: true, summary: { distributors: 0, epochs: 0 } });
  });

  describe("with more old epochs than one run compares", () => {
    const [OLD, HOUR] = [2_100, 3_600n];
    /** Those that can still change, or have ended a short time ago. */
    let recent: string[];
    let asking: MockInstance<TestOps["client"]["readContract"]>;

    beforeEach(async () => {
      const { db } = ops;
      await db.delete(opsRuns);
      const { timestamp: now } = await chain.client.getBlock();
      const [known] = await db.select().from(epochs);
      if (known === undefined) throw new Error("there is no epoch");
      // The contract knows none of these, and then it says that nothing was claimed.
      const other = { ...known, distributor: quiet, claimed: 0n, claimedCount: 0, status: "closed" as const, expiresAt: now - 49n * HOUR };
      const more = [
        { ...other, status: "proposed" as const, total: 0n, claimableAt: null, expiresAt: null },
        { ...other, status: "review" as const, total: 0n, expiresAt: now + HOUR },
        { ...other, expiresAt: now - 47n * HOUR },
        { ...other, status: "cancelled" as const, claimableAt: null, expiresAt: null, cancelledAt: now - 47n * HOUR },
      ];
      const rows = [...Array.from({ length: OLD }, () => other), ...more].map((row, i) => ({ ...row, id: i + 1 }));
      await db.insert(epochs).values(rows);
      recent = more.map((_, i) => `${quiet}:${OLD + i + 1}`);
      ops = { ...ops, client: { ...ops.client } };
      asking = vi.spyOn(ops.client, "readContract");
    });

    /** Runs the job, stores the result as usual, and returns the epochs that the contracts were asked about. */
    const play = async (job: Job["run"] = createDriftCheck(ops).run, hasPassed = true): Promise<string[]> => {
      asking.mockClear();
      const outcome = await job(signal);
      expect(outcome).toMatchObject({ passed: true, summary: { epochs: OLD + 5, differences: [] } });
      await ops.db.insert(opsRuns).values({ command: "drift-check", commit: COMMIT, passed: hasPassed, summary: JSON.parse(toJson(outcome?.summary)) as Record<string, unknown> });
      return asking.mock.calls.flatMap(([{ address, functionName, args }]) => (functionName === "epoch" ? [`${address}:${String(args?.[0])}`] : [])).sort();
    };

    it("compares the open ones and those of the last two days each time, and the others in turns", async () => {
      const rounds = [await play(), await play(), await play(), await play()];
      expect(rounds.map(({ length }) => length)).toEqual([1_004, 1_004, 105, 1_004]);
      for (const asked of rounds) expect(asked).toEqual(expect.arrayContaining(recent));
      expect(new Set(rounds.slice(0, 3).flat()).size).toBe(OLD + 5);
      expect(rounds[3]).toEqual(rounds[0]);
      const stored = await ops.db.select().from(opsRuns).orderBy(asc(opsRuns.id));
      expect(stored.map(({ summary }) => summary.epochsCompared)).toEqual(rounds.map(({ length }) => length));
    });

    it("compares the same ones once more after a run that has found a difference", async () => {
      await play();
      const asked = await play(undefined, false);
      expect(await play()).toEqual(asked);
      expect(await play()).not.toEqual(asked);
    });

    it("compares all of them for somebody who asks for it", async () => {
      expect(await play((aborted) => runOnce(createDriftCheck(ops), aborted))).toHaveLength(OLD + 5);
    });
  });

  it("can't be done without an indexer that moves", async () => {
    await ops.db.update(chainHead).set({ updatedAt: new Date(Date.now() - 20 * 60_000) });
    await expect(check()).rejects.toThrow("the indexer has not moved for 20 minutes");
    await ops.db.delete(chainHead);
    expect(await check()).toBeNull();
  });
});

describe("the audit of the published ledgers", () => {
  const audit = () => createRecomputeAudit(ops).run(signal);

  it("reaches the same result as the contract", async () => {
    let path = "";
    answer = (asked) => {
      path = asked;
      return { body: epoch.ledger };
    };
    expect(await audit()).toEqual({ passed: true, summary: { checks: 1, matches: 1, epochs: [`${paying}:1`], problems: [] } });
    expect(path).toBe(`/v1/ledgers/${epoch.dataHash}`);
    expect(ops.alarms).toEqual([]);
  });

  it("raises an alarm about a ledger that is not the one that was paid out", async () => {
    const other = new Uint8Array(epoch.ledger);
    const last = other.length - 1;
    other[last] = (other[last] ?? 0) ^ 1;
    answer = () => ({ body: other });
    expect(await audit()).toMatchObject({ passed: false, summary: { checks: 1, matches: 0, problems: [`epoch 1 of ${paying}: the ledger has another hash`] } });
    expect(ops.alarms).toEqual([{ code: "RECOMPUTE_MISMATCH", message: `epoch 1 of ${paying} can't be recomputed: the ledger has another hash` }]);
  });

  it("fails without an alarm while the API is away", async () => {
    answer = () => ({ status: 503, body: {} });
    await expect(audit()).rejects.toThrow(`the API answered with 503 for the ledger of epoch 1 of ${paying}`);
    expect(ops.alarms).toEqual([]);
  });

  it("looks only at epochs that have opened, and that our own publisher has proposed", async () => {
    await ops.db.update(epochs).set({ claimableAt: 10n ** 12n });
    expect(await audit()).toBeNull();
    await ops.db.update(epochs).set({ claimableAt: null, status: "cancelled" });
    expect(await audit()).toBeNull();
    await ops.db.update(epochs).set({ claimableAt: 1n, status: "closed" });
    expect(await audit()).toMatchObject({ passed: true });
    await ops.db.update(epochs).set({ publisher: newAddress() });
    expect(await audit()).toBeNull();
  });
});

describe("the comparison of both engines", () => {
  const compare = () => compareEngines({ db: ops.db, client: chain.reader, signal }, paying, 1n);
  const store = async (body: Uint8Array) => {
    await ops.db.delete(ledgers);
    await ops.db.insert(ledgers).values({ dataHash: epoch.dataHash, bodyGzip: gzipSync(body), rawBytes: body.length, resultGzip: new Uint8Array(), tree: new Uint8Array() });
  };

  beforeAll(() => {
    execFileSync("node", [fileURLToPath(new URL("../../../attester/fetch-engine.mjs", import.meta.url))], { stdio: "inherit" });
  });

  it("shows what each of them makes of the ledger of an epoch, and what the contract says", async () => {
    await store(epoch.ledger);
    const { passed, summary } = await compare();
    expect(passed).toBe(true);
    expect(summary).toMatchObject({ status: "Open", enginesAgree: true, proposed: [`root,${epoch.root}`, `total,${epoch.total}`] });
    expect(summary.second).toEqual(summary.first);
    expect(summary.first).toEqual(expect.arrayContaining([`ledger,${epoch.dataHash}`, `root,${epoch.root}`, `total,${epoch.total}`, "count,2"]));
  });

  it("needs the ledger that the contract names", async () => {
    await store(epoch.ledger.slice(1));
    await expect(compare()).rejects.toThrow("has another hash");
    await ops.db.delete(ledgers);
    await expect(compare()).rejects.toThrow(`Azara doesn't have the ledger ${epoch.dataHash} of this epoch`);
    await expect(compareEngines({ db: ops.db, client: chain.reader, signal }, paying, 2n)).rejects.toThrow(`${paying} has no epoch 2`);
  });
});
