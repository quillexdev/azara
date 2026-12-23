// What /launch says in one large sentence, and what the owner has to do for it. docs/08 section 16 has
// the texts, docs/15 section 5 the rules behind the states.
import { formatAmount } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import type { Costs, LaunchResponse, LaunchStep } from "@azara/protocol/api";
import type { Look } from "@/components/status/headline.tsx";
import { dateText } from "@/lib/format.ts";
import type { NetworkName } from "./networks.ts";

export type GateItem = LaunchResponse["gate"]["items"][number];

export type Funding = {
  network: NetworkName;
  address: Address;
  /** In ETH, with every digit. */
  balance: string;
  missing: string;
  /** What the whole amount is for. */
  costs: readonly { label: string; amount: string }[];
};

export type NextStep = Look & {
  /** What the owner has to know before doing it. */
  warning: string | null;
  /** What the sentence means for the owner. */
  notes: readonly string[];
  /** The step that is running, or the one that stopped. */
  step: LaunchStep | null;
  /** Where to send ETH, if the launch waits for it. */
  funding: Funding | null;
  /** What still has to pass before mainnet. */
  failed: readonly GateItem[];
  /** The website of production, once it is open. */
  siteUrl: string | null;
};

const HOUR = 3_600;
const ETH_DECIMALS = 18;

const MESSAGE = '"Read PROGRESS.md and fix the launch."';
const ASK_AGENT = `Open the project with your coding agent and send: ${MESSAGE}`;
const GOES_ON = "Once it has arrived, everything else happens by itself.";
const ARRIVED = "The funds have arrived.";

const WORKING = { text: "Deploying and testing. Nothing to do.", tone: "leaf", glyph: "half" } as const;
const NOTHING_ELSE = { warning: null, notes: [], step: null, funding: null, failed: [], siteUrl: null };

/** `now` is in Unix seconds. `isMismatched` is what lib/site.ts says about the settings of this build. */
export function nextStepOf(launch: LaunchResponse, now: number, isMismatched: boolean): NextStep {
  const next = byState(launch, now);
  // The server names the address, and this build the network. They may not belong together.
  if (isMismatched && next.funding !== null) {
    return {
      ...NOTHING_ELSE, text: "This site's settings don't match its server.", tone: "danger", glyph: "cross",
      notes: [`Don't send any funds. ${ASK_AGENT}`],
    };
  }
  return next;
}

/**
 * What stands above the results of the gate. Nothing can close it once mainnet has its contracts, so
 * nobody checks it again then. Once mainnet is open, a newer version keeps T8 without any results.
 */
export function gateNoteOf({ testnet, gate: { checkedAt }, mainnet }: LaunchResponse): string {
  if (checkedAt === null) {
    return isDone(testnet.steps, "T8")
      ? "An earlier version passed every check. Since mainnet is open, they don't run again."
      : "Step T8 checks this version. The results appear here.";
  }
  return `Checked on ${dateText(checkedAt)}${isDone(mainnet.steps, "M3") ? "" : ", and again every 10 minutes"}.`;
}

const isDone = (steps: readonly LaunchStep[], id: string) => steps.some((step) => step.id === id && step.state === "done");

function byState({ testnet, gate, mainnet }: LaunchResponse, now: number): NextStep {
  switch (mainnet.state) {
    case "done":
      return live(mainnet.siteUrl, testnet.steps);
    case "needs_agent":
      return stopped(mainnet.steps);
    case "running":
      return { ...NOTHING_ELSE, ...WORKING, step: currentOf(mainnet.steps) };
    case "waiting_for_funds":
      return fundMainnet(mainnet, gate);
    case "locked":
      break;
  }
  switch (testnet.state) {
    case "needs_agent":
      return stopped(testnet.steps);
    case "waiting_for_funds":
      return fundTestnet(testnet);
    case "running":
      return { ...NOTHING_ELSE, ...WORKING, step: currentOf(testnet.steps) };
    case "soaking":
      return watching(testnet, now);
    case "done":
      return checked(gate);
  }
}

function live(siteUrl: string | null, testnetSteps: readonly LaunchStep[]): NextStep {
  const next = { ...NOTHING_ELSE, text: "Azara is live.", tone: "leaf", glyph: "full", siteUrl } as const;
  // Every new version goes through the test network again, while the site stays open.
  const step = testnetSteps.find(({ state }) => state === "needs_agent") ?? null;
  return step === null ? next : { ...next, step, notes: [`A newer version needs attention on the test network. ${ASK_AGENT}`] };
}

function stopped(steps: readonly LaunchStep[]): NextStep {
  return { ...NOTHING_ELSE, text: "This step needs attention.", tone: "danger", glyph: "cross", notes: [ASK_AGENT], step: currentOf(steps) };
}

function fundTestnet({ address, requiredWei, costs, balanceWei, steps }: LaunchResponse["testnet"]): NextStep {
  const funding = fundingOf("testnet", address, requiredWei, costs, balanceWei);
  if (funding === null) return { ...NOTHING_ELSE, ...WORKING, notes: [ARRIVED], step: currentOf(steps) };
  return {
    ...NOTHING_ELSE, text: `Send ${ether(requiredWei)} testnet ETH to deploy the contracts.`, tone: "neutral", glyph: "dashed",
    notes: ["Testnet ETH has no value. The faucet gives 0.01 testnet ETH once every 24 hours, so you may need it more than once.", GOES_ON],
    funding,
  };
}

function fundMainnet({ address, requiredWei, costs, balanceWei, steps }: LaunchResponse["mainnet"], gate: LaunchResponse["gate"]): NextStep {
  // Production has passed too, but it hasn't told its address yet.
  if (address === null || requiredWei === null || costs === null || balanceWei === null) return waitingForProduction();
  const funding = fundingOf("mainnet", address, requiredWei, costs, balanceWei);
  if (funding === null) return { ...NOTHING_ELSE, ...WORKING, notes: [ARRIVED], step: currentOf(steps) };
  const limit = gate.items.find(({ id }) => id === "limits")?.detail;
  return {
    ...NOTHING_ELSE, text: `Ready for mainnet. Sending ${ether(requiredWei)} ETH to this address starts the mainnet deployment.`,
    tone: "leaf", glyph: "full", warning: "This uses real funds.", funding,
    notes: [...(limit === undefined ? [] : [`${limit} Anything above that rolls into the next one.`]), GOES_ON],
  };
}

function watching({ soakEndsAt, steps }: LaunchResponse["testnet"], now: number): NextStep {
  const step = steps.find(({ id }) => id === "T7") ?? null;
  // The watch begins when its three distributors exist.
  if (soakEndsAt === null) return { ...NOTHING_ELSE, ...WORKING, step };
  const hours = Math.ceil((soakEndsAt - now) / HOUR);
  const left = hours < 1 ? "Almost done." : hours === 1 ? "1 hour left." : `${hours} hours left.`;
  return {
    ...NOTHING_ELSE, text: `Watching the test network. ${left}`, tone: "leaf", glyph: "half", step,
    notes: [`It ends on ${dateText(soakEndsAt)}. There is nothing to do until then.`],
  };
}

function checked({ passed, items }: LaunchResponse["gate"]): NextStep {
  if (passed) return waitingForProduction();
  const failed = items.filter((item) => !item.passed);
  // An older version may have been checked, and this one not yet.
  if (failed.length === 0) return { ...NOTHING_ELSE, ...WORKING };
  return {
    ...NOTHING_ELSE, text: `${failed.length} ${failed.length === 1 ? "check" : "checks"} didn't pass.`, tone: "danger", glyph: "cross", failed,
    notes: [
      "They run again every 10 minutes, and mainnet stays locked until all of them pass.",
      `Some only need time. For the others, open the project with your coding agent and send: ${MESSAGE}`,
    ],
  };
}

function waitingForProduction(): NextStep {
  return {
    ...NOTHING_ELSE, text: "Every check passed. Waiting for production.", tone: "leaf", glyph: "half",
    notes: ["The address for mainnet appears here as soon as production runs this version."],
  };
}

/** Several steps can be open at once. The last of them is the one that the others wait for. */
function currentOf(steps: readonly LaunchStep[]): LaunchStep | null {
  return steps.find(({ state }) => state === "needs_agent") ?? steps.findLast(({ state }) => state === "running" || state === "waiting") ?? null;
}

/** Null when enough has arrived. */
function fundingOf(network: NetworkName, address: Address, requiredWei: string, parts: Costs, balanceWei: string): Funding | null {
  const missing = BigInt(requiredWei) - BigInt(balanceWei);
  if (missing <= 0n) return null;
  const costs = [
    { label: "Creating the contracts", amount: ether(parts.deployWei) },
    { label: "Tests", amount: ether(parts.testsWei) },
    { label: "First payout", amount: ether(parts.canaryWei) },
    { label: "Gas for 90 days", amount: ether(parts.reserveWei) },
  ];
  return { network, address, balance: ether(balanceWei), missing: ether(missing), costs };
}

/** Every digit, because people copy these amounts into their wallet. */
function ether(wei: bigint | string): string {
  return formatAmount(BigInt(wei), ETH_DECIMALS);
}
