// The whole launch, with the real services around it. Whatever the autopilot does, it is killed
// right before and right after it, and no contract and no transaction may ever come twice.
import { readSetting } from "@azara/db";
import { outboxTxs } from "@azara/db/schema";
import type { Address } from "@azara/protocol";
import { factoryAbi } from "@azara/protocol/abi";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { afterEach, expect, inject, it } from "vitest";
import { planContracts } from "../contracts/plan.ts";
import { startLaunch } from "../testing/launch.ts";
import type { Launch } from "../testing/launch.ts";

const LONG = 240_000;
let launch: Launch;
/** Lets the chain run ahead, a few seconds at a time, so that every service still keeps up. */
let clock: NodeJS.Timeout | undefined;

afterEach(async () => {
  clearInterval(clock);
  await launch.stop();
}, 60_000);

const hurry = (seconds: number) => {
  clock = setInterval(() => void launch.chain.wait(seconds).catch(() => undefined), 300);
};

/** Every transaction of the Treasury is one that it wanted, and it wanted each only once. */
async function expectNothingTwice() {
  const { db, chain, addresses } = launch;
  // One that was never signed has no nonce, and nobody can send it any more.
  const isSigned = and(eq(outboxTxs.sender, addresses.Treasury), isNotNull(outboxTxs.nonce));
  const rows = await db.select().from(outboxTxs).where(isSigned).orderBy(asc(outboxTxs.nonce));
  expect(rows.filter(({ status }) => status !== "confirmed").map(({ purpose, nonce, error }) => ({ purpose, nonce, error }))).toEqual([]);
  expect(rows.map(({ nonce }) => nonce)).toEqual(rows.map((_, nonce) => nonce));
  expect(await chain.client.getTransactionCount({ address: addresses.Treasury })).toBe(rows.length);
  const created = await chain.client.getContractEvents({ abi: factoryAbi, address: addresses.AzaraFactory as Address, eventName: "DistributorCreated", fromBlock: 0n });
  expect(created).toHaveLength(rows.filter(({ purpose }) => purpose.endsWith(":create")).length);
  return rows.map(({ purpose }) => purpose);
}

it("gets through every step on a test network, although it is killed at each of them", async () => {
  launch = await startLaunch({ appEnv: "rehearsal", postgresPort: inject("postgresPort") });
  const { addresses, chain, deaths, suites } = launch;
  launch.haunt();
  await launch.untilStep("T1", "waiting", 60, "Waiting for");
  // It has to get by with exactly what it asks for.
  const required = BigInt((await readSetting(launch.db, "funding"))?.requiredWei ?? 0);
  await chain.client.setBalance({ address: addresses.Treasury, value: required - 1n });
  await launch.untilStep("T1", "waiting", 10, "0.000000000000000001 testnet ETH is missing");
  expect(await chain.client.getTransactionCount({ address: addresses.Treasury })).toBe(0);
  await chain.client.setBalance({ address: addresses.Treasury, value: required });
  await launch.untilStep("T3", "done", 60);
  launch.restartServices();
  hurry(4);
  await launch.untilStep("T8", "done", 180);

  const purposes = await expectNothingTwice();
  const contracts = planContracts("rehearsal", addresses.Treasury);
  expect(purposes.slice(0, 4)).toEqual(contracts.map(({ purpose }) => purpose));
  expect(purposes.filter((purpose) => purpose.endsWith(":create"))).toHaveLength(3);
  expect([...deaths].filter((place) => place.startsWith("step ")).sort()).toEqual(["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"].map((id) => `step ${id}`));
  expect([...deaths].filter((place) => place.includes("sending"))).toHaveLength(2 * purposes.length);
  expect([...new Set(suites)]).toEqual(["acceptance chain", "acceptance api", "acceptance web", "acceptance content", "canary"]);
  expect(await launch.autopilot.stop()).toBe(0);
}, LONG);
