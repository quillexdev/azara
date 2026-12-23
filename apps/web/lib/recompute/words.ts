// What a recompute says, step by step and at the end. See docs/08 section 7.
import type { EpochState } from "@azara/protocol/api";
import { settings } from "../config.ts";
import { bytesText, countOf } from "../format.ts";
import { differences } from "./compare.ts";
import type { Value } from "./compare.ts";
import type { Computation, Missing, Outcome, Report, Step } from "./run.ts";
import type { EpochRef } from "./target.ts";

const DOWNLOAD: readonly Step[] = ["chain", "ledger", "hash", "compute", "tree"];
/** A file names its epoch, so it has to be opened before anybody asks the chain. */
const OPEN_FILE: readonly Step[] = ["ledger", "chain", "hash", "compute", "tree"];

export function stepsOf(isFile: boolean): readonly Step[] {
  return isFile ? OPEN_FILE : DOWNLOAD;
}

export function stepText(step: Step, isFile: boolean, { bytes, payouts }: Pick<Report, "bytes" | "payouts">): string {
  const size = bytes === null ? "" : ` (${bytesText(bytes)})`;
  switch (step) {
    case "chain":
      return "Reading the epoch from the chain";
    case "ledger":
      return isFile ? `Reading the file${size}` : `Downloading the ledger${size}`;
    case "hash":
      return "Matching its hash";
    case "compute":
      // The number comes from the chain, and a chosen file can be the ledger of another epoch.
      return payouts === null || isFile ? "Computing the payouts" : `Computing ${countOf(payouts, "payout")}`;
    case "tree":
      return "Building the tree";
  }
}

/** `0.4 seconds`. Never none at all, because nothing takes no time. */
export function timeText(milliseconds: number): string {
  const tenths = Math.max(1, Math.round(milliseconds / 100));
  return `${Math.floor(tenths / 10)}.${tenths % 10} seconds`;
}

export const VALUE_NAMES: Record<Value, string> = {
  hash: "Ledger hash", root: "Root", total: "Total", recipients: "Recipients", chain: "Network", distributor: "Distributor",
  epoch: "Epoch", policy: "Policy hash", start: "Period start", end: "Period end",
};

export type Verdict = {
  title: "Match" | "No match" | "Computed";
  text: string;
  /** Whether something is wrong with the epoch, and not just with a file that the visitor chose. */
  isReportable: boolean;
};

/** The result in a few words. */
export function titleOf(outcome: Outcome, isFile: boolean): string {
  switch (outcome.kind) {
    case "computed":
      return verdictOf(outcome, isFile).title;
    case "missing":
      return "Not found";
    case "not-a-ledger":
      return "This file isn't a ledger.";
    case "too-large":
      return tooLargeText(outcome.bytes);
  }
}

export function tooLargeText(bytes: number): string {
  return `This ledger is ${bytesText(bytes)}. Recompute it on a computer:`;
}

const REPORT_IT = "Don't rely on this epoch, and report it.";

/** Says only what the comparison has shown. */
export function verdictOf({ epoch, computed, comparisons, missing, isMatch }: Computation, isFile: boolean): Verdict {
  if (comparisons === null) return { title: "Computed", text: missingText(missing, epoch), isReportable: false };
  if (isMatch) {
    return { title: "Match", text: "Your browser reached the same root that is stored on chain.", isReportable: false };
  }
  const wrong = new Set(differences(comparisons).map(({ value }) => value));
  // Then the file says nothing about the epoch. It may simply be the wrong one.
  if (isFile && wrong.has("hash")) {
    return { title: "No match", text: `This file isn't the ledger whose hash is stored on chain for epoch ${epoch.id}.`, isReportable: false };
  }
  return { title: "No match", text: `${whatIsWrong(wrong, computed.result === null)} ${REPORT_IT}`, isReportable: true };
}

function whatIsWrong(wrong: ReadonlySet<Value>, isRefused: boolean): string {
  if (isRefused) {
    return wrong.has("hash")
      ? "Azara's server sent something other than the ledger whose hash is stored on chain, and it can't be computed."
      : "The file whose hash is stored on chain isn't a valid ledger, so nobody can compute this epoch.";
  }
  if (wrong.has("root")) return "Your browser reached a different root.";
  if (wrong.has("hash")) return "Azara's server sent something other than the ledger whose hash is stored on chain.";
  return "Your browser reached the same root, but the ledger and the chain disagree about something else.";
}

/**
 * A match says that the payouts follow from the ledger. Whether anybody can claim them is something
 * else. `azara verify` in packages/cli has the same sentences.
 */
export const STATUS_NOTES: Partial<Record<EpochState, string>> = {
  proposed: "The attester hasn't confirmed this epoch yet.",
  stale: "The attester didn't confirm this epoch in time, so nobody can claim from it.",
  review: "The issuer can still stop this epoch.",
  cancelled: "This epoch was cancelled, so nobody can claim from it.",
};

export function missingText(missing: Missing, { id }: EpochRef): string {
  switch (missing) {
    case "other-chain":
      return "This ledger belongs to another network, so there is nothing to compare it with here.";
    case "no-epoch":
      return `This distributor has no ${id === 0 ? "such epoch" : `epoch ${id}`}, so there is nothing to compare with.`;
    case "no-distributor":
      return "Azara's factory didn't create a distributor at this address, so there is nothing to compare with.";
  }
}

/** Opens a new issue with everything that somebody needs to look into it. */
export function reportUrl({ epoch, refused, comparisons }: Computation): string {
  const all = comparisons ?? [];
  const different = differences(all);
  const shown = all.filter((item) => item.value === "hash" || item.value === "root" || different.includes(item));
  const lines = [
    `Network: ${settings.chainId}`,
    `Distributor: ${epoch.distributor}`,
    `Epoch: ${epoch.id}`,
    ...shown.flatMap(({ value, onChain, computed }) => ["", `${VALUE_NAMES[value]} on chain: ${onChain}`, `${VALUE_NAMES[value]} in my browser: ${computed}`]),
    ...(refused === null ? [] : ["", `The engine refused the ledger: ${refused}`]),
  ];
  const query = new URLSearchParams({ title: `Epoch ${epoch.id} of ${epoch.distributor} doesn't match`, body: lines.join("\n") });
  return `${settings.repoUrl}/issues/new?${query.toString()}`;
}

/** For packages/cli, in a clone of the repository. */
export function verifyCommand({ distributor, id }: EpochRef, isFile = false): string {
  return [
    "node packages/cli/src/main.ts verify \\",
    `    --distributor ${distributor} --epoch ${id} \\`,
    `    --rpc ${settings.rpcUrl}${isFile ? " --ledger epoch.ledger" : ""}`,
  ].join("\n");
}
