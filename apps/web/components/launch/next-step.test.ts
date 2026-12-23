import type { LaunchResponse, LaunchStep } from "@azara/protocol/api";
import { MAINNET_STEPS, TESTNET_STEPS } from "@azara/protocol/launch";
import { expect, test } from "vitest";
import { withSolidDates } from "@/test/dates.ts";
import { gateNoteOf, nextStepOf } from "./next-step.ts";

const NOW = 1_800_000_000;
const HOUR = 3_600;
const TREASURY = "0x7ea5000000000000000000000000000000000001";
const PRODUCTION = "0x7ea5000000000000000000000000000000000002";
const COSTS = { deployWei: "1200000000000000", testsWei: "20000000000000000", canaryWei: "3000000000000000", reserveWei: "25800000000000000" };

type Testnet = LaunchResponse["testnet"];
type Mainnet = LaunchResponse["mainnet"];
type States = Record<string, LaunchStep["state"]>;

function stepsWith(all: readonly { id: string; label: string }[], states: States, detail: string | null = null): LaunchStep[] {
  return all.map(({ id, label }) => {
    const state = states[id] ?? "pending";
    return { id, label, state, startedAt: null, finishedAt: null, transactions: [], detail: state === "pending" ? null : detail };
  });
}

type Changes = { testnet?: Partial<Testnet>; gate?: Partial<LaunchResponse["gate"]>; mainnet?: Partial<Mainnet> };

function launchOf({ testnet = {}, gate = {}, mainnet = {} }: Changes): LaunchResponse {
  return {
    commit: "908063c",
    testnet: {
      state: "done", chainId: 46630, address: TREASURY, requiredWei: "50000000000000000", costs: COSTS, balanceWei: "0", soakEndsAt: null,
      steps: stepsWith(TESTNET_STEPS, {}), ...testnet,
    },
    gate: { passed: false, checkedAt: null, items: [], ...gate },
    mainnet: {
      state: "locked", address: null, requiredWei: null, costs: null, balanceWei: null, siteUrl: null, steps: stepsWith(MAINNET_STEPS, {}), ...mainnet,
    },
  };
}

const launchWith = (changes: Changes, isMismatched = false) => nextStepOf(launchOf(changes), NOW, isMismatched);

const item = (id: string, passed: boolean, detail = "") => ({ id, label: `About ${id}`, passed, detail });
const READY = { state: "waiting_for_funds", address: PRODUCTION, requiredWei: "12000000000000000", costs: COSTS, balanceWei: "0" } as const;

test("asks for testnet ETH, and says what is still missing", () => {
  const next = launchWith({ testnet: { state: "waiting_for_funds" } });
  expect(next.text).toBe("Send 0.05 testnet ETH to deploy the contracts.");
  expect(next.funding).toMatchObject({ network: "testnet", address: TREASURY, balance: "0", missing: "0.05" });
  expect(next.funding?.costs.map(({ label, amount }) => `${label}: ${amount}`)).toEqual([
    "Creating the contracts: 0.0012", "Tests: 0.02", "First payout: 0.003", "Gas for 90 days: 0.0258",
  ]);
  expect(next.warning).toBeNull();

  const partly = launchWith({ testnet: { state: "waiting_for_funds", balanceWei: "20000000000000001" } });
  expect(partly.text).toBe("Send 0.05 testnet ETH to deploy the contracts.");
  expect(partly.funding).toMatchObject({ balance: "0.020000000000000001", missing: "0.029999999999999999" });
});

test("asks for nothing any more as soon as enough has arrived", () => {
  for (const balanceWei of ["50000000000000000", "90000000000000000"]) {
    const next = launchWith({ testnet: { state: "waiting_for_funds", balanceWei } });
    expect(next).toMatchObject({ text: "Deploying and testing. Nothing to do.", funding: null, notes: ["The funds have arrived."] });
  }
  expect(launchWith({ gate: { passed: true }, mainnet: { ...READY, balanceWei: READY.requiredWei } }).funding).toBeNull();
});

test("never asks for funds while the settings of the site don't match its server", () => {
  const waiting = [{ testnet: { state: "waiting_for_funds" } }, { gate: { passed: true }, mainnet: READY }] as const;
  for (const changes of waiting) {
    expect(launchWith(changes).funding).not.toBeNull();
    const next = launchWith(changes, true);
    expect(next).toMatchObject({ text: "This site's settings don't match its server.", tone: "danger", warning: null, funding: null });
    expect(next.notes[0]).toContain("Don't send any funds.");
  }
  // It changes nothing where nobody is asked for anything.
  const running = { testnet: { state: "running" } } as const;
  expect(launchWith(running, true)).toEqual(launchWith(running));
});

test("names the step that the others wait for while it works", () => {
  const steps = stepsWith(TESTNET_STEPS, { T1: "done", T2: "done", T3: "done", T4: "done", T5: "waiting", T6: "running" });
  const next = launchWith({ testnet: { state: "running", steps } });
  expect(next.text).toBe("Deploying and testing. Nothing to do.");
  expect(next.step?.id).toBe("T6");
});

test("counts the hours of the watch, and never below zero", () => {
  const textAt = (left: number | null) =>
    launchWith({
      testnet: { state: "soaking", soakEndsAt: left === null ? null : NOW + left, steps: stepsWith(TESTNET_STEPS, { T5: "waiting", T7: "waiting" }) },
    });
  expect(textAt(41 * HOUR).text).toBe("Watching the test network. 41 hours left.");
  expect(textAt(40 * HOUR + 1).text).toBe("Watching the test network. 41 hours left.");
  expect(textAt(60).text).toBe("Watching the test network. 1 hour left.");
  expect(textAt(0).text).toBe("Watching the test network. Almost done.");
  expect(textAt(-HOUR).text).toBe("Watching the test network. Almost done.");
  expect(textAt(null).text).toBe("Deploying and testing. Nothing to do.");
  expect(textAt(41 * HOUR).step?.id).toBe("T7");
});

test("lists what didn't pass", () => {
  const items = [item("suites", true), item("rpc", false), item("review", false)];
  const next = launchWith({ gate: { checkedAt: NOW, items } });
  expect(next.text).toBe("2 checks didn't pass.");
  expect(next.failed.map(({ id }) => id)).toEqual(["rpc", "review"]);
  expect(launchWith({ gate: { checkedAt: NOW, items: [item("rpc", false)] } }).text).toBe("1 check didn't pass.");
});

test("says when the gate is checked, and when nobody checks it any more", () => {
  const noteWith = (checkedAt: number | null, states: States) => gateNoteOf(launchOf({
    testnet: { steps: stepsWith(TESTNET_STEPS, states) }, gate: { checkedAt }, mainnet: { steps: stepsWith(MAINNET_STEPS, states) },
  }));
  const checked = withSolidDates("Checked on 15 Jan 2027, 08:00 UTC");
  expect(noteWith(null, { T7: "running" })).toBe("Step T8 checks this version. The results appear here.");
  expect(noteWith(NOW, { T8: "done", M3: "running" })).toBe(`${checked}, and again every 10 minutes.`);
  expect(noteWith(NOW, { T8: "done", M3: "done" })).toBe(`${checked}.`);
  // Another factory on the test network starts everything again there.
  expect(noteWith(null, { T1: "done", M3: "done", M6: "done" })).toBe("Step T8 checks this version. The results appear here.");
  expect(noteWith(null, { T8: "done", M3: "done", M6: "done" })).toBe("An earlier version passed every check. Since mainnet is open, they don't run again.");
});

test("goes on working while nobody has checked this version", () => {
  expect(launchWith({}).text).toBe("Deploying and testing. Nothing to do.");
});

test("shows the address for mainnet with a warning and the limit", () => {
  const gate = { passed: true, items: [item("limits", true, "The publisher pays out at most 2 ETH in one epoch, and the attester refuses more.")] };
  const next = launchWith({ gate, mainnet: { ...READY, balanceWei: "5000000000000000" } });
  expect(next.text).toBe("Ready for mainnet. Sending 0.012 ETH to this address starts the mainnet deployment.");
  expect(next.warning).toBe("This uses real funds.");
  expect(next.notes[0]).toBe(
    "The publisher pays out at most 2 ETH in one epoch, and the attester refuses more. Anything above that rolls into the next one.",
  );
  expect(next.funding).toMatchObject({ network: "mainnet", address: PRODUCTION, balance: "0.005", missing: "0.007" });
});

test("shows no address for mainnet until production has told it", () => {
  const gate = { passed: true };
  for (const mainnet of [{}, { ...READY, address: null }, { ...READY, requiredWei: null }, { ...READY, costs: null }]) {
    expect(launchWith({ gate, mainnet })).toMatchObject({ text: "Every check passed. Waiting for production.", funding: null });
  }
});

test("locks mainnet again when a check fails later", () => {
  const steps = stepsWith(MAINNET_STEPS, { M1: "done", M2: "done", M3: "running" });
  expect(launchWith({ gate: { items: [item("rpc", false)] }, mainnet: { steps } }).text).toBe("1 check didn't pass.");
});

test("calls for the agent, with the step and its reason", () => {
  const steps = stepsWith(TESTNET_STEPS, { T1: "done", T2: "needs_agent", T5: "waiting" }, "The simulation of the deployment failed.");
  const next = launchWith({ testnet: { state: "needs_agent", steps } });
  expect(next.text).toBe("This step needs attention.");
  expect(next.notes).toEqual(['Open the project with your coding agent and send: "Read PROGRESS.md and fix the launch."']);
  expect(next.step).toMatchObject({ id: "T2", detail: "The simulation of the deployment failed." });
});

test("puts mainnet before the test network", () => {
  const running = stepsWith(MAINNET_STEPS, { M1: "done", M2: "done", M3: "done", M4: "done", M5: "running" });
  expect(launchWith({ gate: { passed: true }, mainnet: { state: "running", steps: running } }).step?.id).toBe("M5");
  const broken = stepsWith(MAINNET_STEPS, { M1: "done", M2: "done", M3: "needs_agent" });
  const next = launchWith({ testnet: { state: "soaking" }, mainnet: { state: "needs_agent", steps: broken } });
  expect(next).toMatchObject({ text: "This step needs attention.", step: { id: "M3" } });
});

test("is done when the site is open, and still tells about a newer version in trouble", () => {
  const mainnet = { state: "done", siteUrl: "https://azara.example" } as const;
  expect(launchWith({ mainnet })).toMatchObject({ text: "Azara is live.", siteUrl: "https://azara.example", notes: [], step: null });
  const next = launchWith({ mainnet, testnet: { state: "needs_agent", steps: stepsWith(TESTNET_STEPS, { T6: "needs_agent" }) } });
  expect(next.text).toBe("Azara is live.");
  expect(next.step?.id).toBe("T6");
  expect(next.notes[0]).toContain("Read PROGRESS.md and fix the launch.");
});
