// Everything that has to be true before a contract may go to mainnet. /launch shows each item to
// the owner, so its label is for somebody who doesn't write code. See docs/12 section 7.
import { readSetting, writeSetting } from "@azara/db";
import type { Settings } from "@azara/db";
import { pause } from "@azara/shared";
import { lastRun } from "../jobs/runs.ts";
import type { Ops } from "./context.ts";
import { parseEvidence } from "./evidence.ts";
import type { Evidence } from "./evidence.ts";
import { checkAssets, checkLimits, checkRpcs } from "./production.ts";
import { explain, readStep } from "./steps.ts";
import { SUITES } from "./suites.ts";
import type { Tools } from "./tools.ts";

export const GATE_ITEMS = [
  { id: "rehearsal", label: "The full rehearsal passed three times in a row" },
  { id: "suites", label: "Every test passed on the test network" },
  { id: "contracts", label: "The contracts passed every automated check" },
  { id: "review", label: "The last review of the code found nothing new" },
  { id: "soak", label: "The test network ran on its own without a problem" },
  { id: "rpc", label: "Two independent connections to mainnet agree" },
  { id: "restore", label: "A backup was restored, and the system caught up" },
  { id: "assets", label: "ETH, WETH and USDG on mainnet are the right ones" },
  { id: "limits", label: "Every payout on mainnet has an upper limit" },
] as const;

type GateId = (typeof GATE_ITEMS)[number]["id"];
type Check = () => Finding | Promise<Finding>;
export type Finding = { passed: boolean; detail: string };

/** Both environments ask each other every minute. An older answer says nothing about now. */
const ANSWER_SECONDS = 600;
/** Each checks its own half every ten minutes. */
const CHECK_SECONDS = 3_600;
const LOWEST_COVERAGE = 98;
const FEWEST_MUTATIONS = 15;
const READS = 3;
const READ_AGAIN_MS = 5_000;

const failed = (detail: string): Finding => ({ passed: false, detail });
const seconds = () => Math.floor(Date.now() / 1_000);

/** Checks what this environment can answer for, and stores the result under its commit. */
export async function checkGate(ops: Ops, tools: Pick<Tools, "readEvidence">, signal: AbortSignal): Promise<Settings["gate"]> {
  const { commit } = ops;
  const checks = checksOf(ops, tools, signal);
  const items = await Promise.all(
    GATE_ITEMS.flatMap(({ id, label }) => {
      const check = checks[id];
      return check === undefined ? [] : [safely(check).then((finding) => ({ id, label, ...finding }))];
    }),
  );
  signal.throwIfAborted();
  const gate = { commit, passed: items.every(({ passed }) => passed), checkedAt: seconds(), items };
  await writeSetting(ops.db, "gate", gate);
  return gate;
}

/** A check that can't be made has not passed. */
async function safely(check: Check): Promise<Finding> {
  try {
    return await check();
  } catch (error) {
    return failed(`It could not be checked: ${explain(error)}.`);
  }
}

/** Why mainnet is still closed. Null when staging has passed everything with this very commit. */
export function whyClosed(peer: Settings["peer"] | null, commit: string): string | null {
  const problem = whyNotHeard(peer, "staging", commit);
  if (problem !== null || peer === null) return problem;
  const { passed, checkedAt, items } = peer.gate;
  const isComplete = passed && checkedAt !== null && GATE_ITEMS.every(({ id }) => items.some((item) => item.id === id && item.passed));
  return isComplete ? null : "Waiting for the test network to pass every check.";
}

function whyNotHeard(peer: Settings["peer"] | null, env: "staging" | "production", commit: string): string | null {
  const name = env === "staging" ? "The test network" : "Production";
  if (peer?.env !== env) return `${name} has not answered yet.`;
  if (seconds() - peer.receivedAt > ANSWER_SECONDS) return `${name} has not answered for a while.`;
  if (peer.commit !== commit) return `${name} runs another version.`;
  const { checkedAt } = peer.gate;
  return checkedAt !== null && seconds() - checkedAt > CHECK_SECONDS ? `${name} has not checked itself for a while.` : null;
}

function checksOf(ops: Ops, { readEvidence }: Pick<Tools, "readEvidence">, signal: AbortSignal): Partial<Record<GateId, Check>> {
  const { db, commit, config: { appEnv } } = ops;
  const ours = { rpc: () => checkRpcs(ops), assets: () => checkAssets(ops), limits: () => checkLimits(ops) };
  if (appEnv === "production") return ours;

  const theirs = (id: GateId): Check => async () => {
    const peer = await readSetting(db, "peer");
    const problem = whyNotHeard(peer, "production", commit);
    if (problem !== null) return failed(problem);
    const item = peer?.gate.items.find((found) => found.id === id);
    return item === undefined ? failed("Production has not checked this yet.") : { passed: item.passed, detail: item.detail };
  };
  let file: Promise<unknown> | null = null;
  const proved = (look: (evidence: Evidence) => Finding): Check => async () => {
    file ??= readPatiently(readEvidence, signal);
    return look(parseEvidence(await file, commit));
  };
  return {
    // The rehearsal has no mainnet behind it, so it practises with itself.
    ...(appEnv === "rehearsal" ? ours : { rpc: theirs("rpc"), assets: theirs("assets"), limits: theirs("limits") }),
    rehearsal: proved(({ tag, rehearsal: { runs } }) => {
      const last = runs.slice(-3);
      if (last.length < 3 || !last.every(({ passed }) => passed)) return failed("The last three runs have not all passed.");
      return { passed: true, detail: `${tag} passed the last three of ${runs.length} runs. ${last.at(-1)?.evidence ?? ""}` };
    }),
    contracts: proved(({ contracts: { slither, coverage, mutations, evidence } }) => {
      const problems = [
        slither.high + slither.medium > 0 && "Slither has open findings of high or medium severity",
        Math.min(...Object.values(coverage)) < LOWEST_COVERAGE && `tests cover less than ${LOWEST_COVERAGE}% of the code`,
        (mutations.planted < FEWEST_MUTATIONS || mutations.caught < mutations.planted) && `tests caught ${mutations.caught} of ${mutations.planted} planted errors`,
      ].filter((problem) => problem !== false);
      if (problems.length > 0) return failed(`Not good enough: ${problems.join(", ")}. ${evidence}`);
      return {
        passed: true,
        detail: `Slither has no open finding of high or medium severity, tests cover at least ${LOWEST_COVERAGE}% of the code, and they caught all ${mutations.planted} planted errors. ${evidence}`,
      };
    }),
    review: proved(({ review: { round, newFindings, evidence } }) =>
      newFindings === 0 ? { passed: true, detail: `Round ${round} found nothing new. ${evidence}` } : failed(`Round ${round} found ${newFindings} new problems. ${evidence}`)),
    restore: proved(({ restore: { passed, evidence } }) =>
      passed ? { passed: true, detail: `The results were the same afterwards. ${evidence}` } : failed(`The last attempt failed. ${evidence}`)),
    suites: async () => {
      const runs = await Promise.all(SUITES.map(async (command) => ({ command, run: await lastRun(db, command, commit) })));
      const missing = runs.filter(({ run }) => run?.passed !== true).map(({ command }) => command);
      return missing.length > 0 ? failed(`Not passed with this version: ${missing.join(", ")}.`) : { passed: true, detail: `Passed with this version: ${SUITES.join(", ")}.` };
    },
    soak: async () => {
      const step = await readStep(db, "T7");
      if (step?.state !== "done" || step.detail.commit !== commit) return failed("The watch over the test network is not over yet.");
      return { passed: true, detail: step.detail.message ?? "" };
    },
  };
}

/** The file lies on another server, which may stumble for a moment. */
async function readPatiently(read: Tools["readEvidence"], signal: AbortSignal): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read(signal);
    } catch (error) {
      if (attempt === READS || signal.aborted) throw error;
      await pause(READ_AGAIN_MS, signal);
    }
  }
}

/** The number that /launch shows, as a sentence. */
export function summarize({ items }: Settings["gate"]): string {
  const missing = items.filter(({ passed }) => !passed).length;
  return missing === 0 ? `All ${items.length} checks passed.` : `${missing} of ${items.length} checks didn't pass.`;
}
