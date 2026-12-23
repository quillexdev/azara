// The whole launch on a test network, with the real services around it. Whatever the autopilot does,
// it is killed right before and right after it, and no contract and no transaction may come twice.
import { readSetting } from "@azara/db";
import { afterEach, expect, inject, it } from "vitest";
import { planContracts } from "../contracts/plan.ts";
import { startLaunch } from "../testing/launch.ts";
import type { Launch } from "../testing/launch.ts";
import { gasPurpose } from "../treasury.ts";

let launch: Launch;

afterEach(async () => {
  await launch.stop();
}, 60_000);

it("gets through every step on a test network, although it is killed at each of them", async () => {
  let attempts = 0;
  launch = await startLaunch({
    appEnv: "rehearsal", postgresPort: inject("postgresPort"),
    stage: { suite: (command) => command !== "acceptance api" || ++attempts > 2 },
  });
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
  launch.hurry(4);
  await launch.untilStep("T8", "done", 220);

  const purposes = await launch.spent();
  const contracts = planContracts("rehearsal", addresses.Treasury);
  expect(purposes.slice(0, 4)).toEqual(contracts.map(({ purpose }) => purpose));
  expect(purposes.slice(4, 6)).toEqual([gasPurpose(addresses.Treasury, 4, addresses.Publisher), gasPurpose(addresses.Treasury, 5, addresses.Attester)]);
  expect(purposes.filter((purpose) => purpose.endsWith(":create"))).toHaveLength(3);
  expect([...deaths].filter((place) => place.startsWith("step ")).sort()).toEqual(["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"].map((id) => `step ${id}`));
  expect([...deaths].filter((place) => place.includes("sending"))).toHaveLength(2 * purposes.length);
  // Only the suite that failed had to run again.
  expect(suites).toEqual(["acceptance chain", "acceptance api", "acceptance api", "acceptance api", "acceptance web", "acceptance content", "canary"]);
  expect(await launch.autopilot.stop()).toBe(0);
}, 300_000);
