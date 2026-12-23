// The launch as the fixture tells it: one scenario for each large sentence of /launch, see docs/08 section
// 16. The steps speak in the words of services/ops/src/autopilot.
import { MAINNET_STEPS, TESTNET_STEPS } from "@azara/protocol/launch";
import { address, CHAIN_ID, FACTORY, hash, USDG, WETH } from "./fixture-world.mjs";

const HOUR = 3_600;
const REPORTS = "https://github.com/quillexdev/azara/blob/main/reports/run-1";
const FACTORY_CHECKED = "The factory passed 14 checks: its address, its code and every value that is fixed for good.";
const SERVICES_READY = "Every service works with the contracts, and both operators have gas for weeks.";

/** What a step says once it is done, and how many transactions it has sent. */
const DONE = {
  T1: ["0.05 testnet ETH arrived.", 0],
  T2: [`The factory is at ${FACTORY}.`, 1],
  T3: [FACTORY_CHECKED, 0],
  T4: [SERVICES_READY, 6],
  T5: ["Anybody can read the source of AzaraFactory, StagingUSD, StagingToken.", 0],
  T6: ["Every test passed, and a first small epoch was paid out as mainnet will do it.", 5],
  T7: ["Three test distributors opened 216 epochs in 72 hours. None was stopped, and 72 comparisons with the chain found no difference.", 12],
  T8: ["All 9 checks passed.", 0],
  M1: ["The test network has passed every check with this version.", 0],
  M2: ["0.012 ETH arrived.", 0],
  M3: [`The factory is at ${address("mainnet factory")}. ${FACTORY_CHECKED} Anybody can read the source of AzaraFactory.`, 1],
  M4: [SERVICES_READY, 2],
  M5: [`Three payouts of ${address("first distributor")} were claimed through the website. The website computed them again with the same result.`, 5],
  M6: ["The site is open, and every test of it passed.", 0],
};

const CHECKS = [
  ["rehearsal", "The full rehearsal passed three times in a row", `v1.0.0 passed the last three of 5 runs. ${REPORTS}/rehearsal-3.md`],
  ["suites", "Every test passed on the test network", "Passed with this version: acceptance chain, acceptance api, acceptance web, acceptance content."],
  ["contracts", "The contracts passed every automated check",
    `Slither has no open finding of high or medium severity, tests cover at least 98% of the code, and they caught all 20 planted errors. ${REPORTS}/S3.md`],
  ["review", "The last review of the code found nothing new", `Round 3 found nothing new. ${REPORTS}/S11.md`],
  ["soak", "The test network ran on its own without a problem", DONE.T7[0]],
  ["rpc", "Two independent connections to mainnet agree",
    "rpc.mainnet.chain.robinhood.com and robinhood-mainnet.g.alchemy.com agree on block 9114021 and on 1204 WETH events up to it."],
  ["restore", "A backup was restored, and the system caught up", `The results were the same afterwards. ${REPORTS}/restore.md`],
  ["assets", "ETH, WETH and USDG on mainnet are the right ones",
    `Chain 4663 pays with ETH. WETH is ${WETH.address} with 18 decimals. USDG is ${USDG.address} with 6 decimals.`],
  ["limits", "Every payout on mainnet has an upper limit",
    "The publisher pays out at most 2 ETH, 2 WETH or 5,000 USDG in one epoch, and the attester refuses more."],
];
const FAILURES = {
  review: `Round 3 found 2 new problems. ${REPORTS}/S11.md`,
  rpc: "Mainnet needs a second RPC from another provider. Put its address into owner.env as RPC_URL_SECONDARY.",
};

const NOT_CHECKED = { passed: false, checkedAt: null, items: [] };
const gateWith = (checkedAt, failures) => ({
  passed: Object.keys(failures).length === 0, checkedAt,
  items: CHECKS.map(([id, label, detail]) => ({ id, label, passed: failures[id] === undefined, detail: failures[id] ?? detail })),
});

const TESTED = { state: "done", done: 8 };
const LOCKED = { state: "locked", done: 0, open: { M1: ["waiting", "Waiting for the test network to pass every check."] } };
const TESTNET_COSTS = { deployWei: "1200000000000000", testsWei: "20000000000000000", canaryWei: "3000000000000000", reserveWei: "25800000000000000" };
const FUNDED = {
  address: address("mainnet treasury"), requiredWei: "12000000000000000", balanceWei: "13100000000000000",
  costs: { deployWei: "410000000000000", testsWei: "2300000000000000", canaryWei: "3000000000000000", reserveWei: "6290000000000000" },
};

/** The services cut addresses short that come with an error. */
const UNVERIFIED = "Nobody took the source yet. AzaraFactory: explorer: the explorer answered with status 503. Sourcify: no answer from https://sourcify.example/…";

/** `done` counts the steps that are over, and `open` has those that say something else. */
const LAUNCHES = {
  waiting: {
    testnet: { state: "waiting_for_funds", done: 0, open: { T1: ["waiting", "Waiting for 0.05 testnet ETH."] }, balanceWei: "0" },
    mainnet: { state: "locked", done: 0 },
  },
  "launch-running": {
    testnet: {
      state: "running", done: 4,
      open: { T5: ["waiting", UNVERIFIED], T6: ["running", 'Running "acceptance chain".'] },
    },
  },
  live: {
    testnet: { state: "soaking", done: 6, open: { T7: ["waiting", "Three test distributors pay out on their own. So far they have opened 93 epochs."] }, hoursLeft: 41 },
  },
  "launch-stuck": {
    testnet: { state: "needs_agent", done: 1, open: { T2: ["needs_agent", "The transaction that creates the factory would fail: insufficient funds for gas."] } },
  },
  "launch-failed": { testnet: { ...TESTED, open: { T8: ["done", "2 of 9 checks didn't pass."] } }, failures: FAILURES },
  "launch-locked": { testnet: TESTED, failures: {} },
  empty: {
    testnet: TESTED, failures: {},
    mainnet: {
      ...FUNDED, state: "waiting_for_funds", done: 1, balanceWei: "5000000000000000",
      open: { M2: ["waiting", "0.005 ETH of 0.012 ETH arrived. 0.007 ETH is missing."] },
    },
  },
  "launch-mainnet": {
    testnet: TESTED, failures: {},
    mainnet: { ...FUNDED, state: "running", done: 4, open: { M5: ["running", "Claiming payout 1 of 3 through the website."] } },
  },
  "launch-mainnet-stuck": {
    testnet: TESTED, failures: {},
    mainnet: { ...FUNDED, state: "needs_agent", done: 2, open: { M3: ["needs_agent", UNVERIFIED] } },
  },
  "launch-done": { testnet: TESTED, failures: {}, mainnet: { ...FUNDED, state: "done", done: 6, siteUrl: "https://azara.example" } },
  // The site has been open for a while, and a newer version stumbles on the test network.
  mismatch: {
    testnet: { state: "needs_agent", done: 5, open: { T6: ["needs_agent", "acceptance web failed in WEB4, WEB7."] } },
    mainnet: { state: "done", done: 6, siteUrl: "https://azara.example" },
  },
};

export const LAUNCH_SCENARIOS = Object.keys(LAUNCHES).filter((name) => name.startsWith("launch-"));

function stepsOf(all, now, { done, open = {} }) {
  return all.map(({ id, label }, index) => {
    const [doneDetail, sent] = DONE[id];
    const [state, detail] = open[id] ?? (index < done ? ["done", doneDetail] : ["pending", null]);
    const startedAt = state === "pending" ? null : now - (all.length - index) * 7 * HOUR;
    return {
      id, label, state, startedAt, finishedAt: state === "done" ? startedAt + 40 * 60 : null,
      transactions: state === "done" ? Array.from({ length: sent }, (_, nth) => hash(`launch ${id} ${nth}`)) : [], detail,
    };
  });
}

export function launchOf(scenario, now, commit) {
  const { testnet, mainnet = LOCKED, failures } = LAUNCHES[scenario];
  const { balanceWei = "31000000000000000", hoursLeft = null } = testnet;
  const mainnetSteps = stepsOf(MAINNET_STEPS, now, mainnet);
  const [first, , contracts] = mainnetSteps;
  // Mainnet begins once the test network has passed, and nobody checks the gate again after M3.
  const testnetSteps = stepsOf(TESTNET_STEPS, (testnet.state === "done" ? first.finishedAt : null) ?? now, testnet);
  const checkedAt = (contracts.finishedAt ?? now) - 4 * 60;
  return {
    commit,
    testnet: {
      state: testnet.state, chainId: CHAIN_ID, address: address("treasury"), requiredWei: "50000000000000000", costs: TESTNET_COSTS, balanceWei,
      soakEndsAt: hoursLeft === null ? null : now + hoursLeft * HOUR, steps: testnetSteps,
    },
    gate: failures === undefined ? NOT_CHECKED : gateWith(checkedAt, failures),
    mainnet: {
      state: mainnet.state, address: mainnet.address ?? null, requiredWei: mainnet.requiredWei ?? null, costs: mainnet.costs ?? null,
      balanceWei: mainnet.balanceWei ?? null,
      siteUrl: mainnet.siteUrl ?? null, steps: mainnetSteps,
    },
  };
}
