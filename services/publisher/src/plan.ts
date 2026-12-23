// Decides what to do next for one distributor. Nothing here reads or writes anything, so
// every rule can be tested on its own. See docs/06 section 5.
import { isLastBeforeNewRules, policyHashFor } from "@azara/chain/distributor";
import type { DistributorState } from "@azara/chain/distributor";
import type { CancelledAs } from "@azara/db";
import { nextPeriod } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import type { HoldCode } from "@azara/protocol/errors";

/** What is stored about the period that comes next. */
export type Job = {
  state: "building" | "built" | "proposed" | "held" | "rolled_over" | "done";
  /** The epoch that was made for the period. While there is none, the newest one before it. */
  epochId: number | null;
  periodEnd: bigint | null;
  lastErrorCode: string | null;
};

export type Cancellation = {
  by: CancelledAs;
  /** What the attester found wrong in it: only that there was more to pay, something about the transfers, or anything else. */
  about: "money" | "transfers" | "other";
  /** How many proposals for the same period the attester has cancelled so far only for the money, and for anything else. */
  forMoney: number;
  rejections: number;
  /** How many of those the attester has no record of. Either somebody else has its key, or it isn't Azara's. */
  unexplained: number;
  /** How many our own key has cancelled without us. */
  strange: number;
};

export type PlanInput = {
  state: DistributorState;
  job: Job | null;
  /** Who cancelled the newest epoch. Null when nobody did, or the indexer has not seen it yet. */
  cancellation: Cancellation | null;
  /** The rules for the next period. Null when nobody has given Azara the file. */
  policy: Policy | null;
  chainId: number;
  safeTime: bigint;
  maxPool: bigint;
};

export type EpochOrder = {
  distributor: Address;
  epochId: bigint;
  policy: Policy;
  policyHash: Hex;
  periodStart: bigint;
  periodEnd: bigint;
  pool: bigint;
};

export type Plan =
  | { action: "wait" }
  | { action: "cancel"; epochId: bigint }
  | { action: "hold"; code: HoldCode; reason: string }
  /** What held the job up is gone, and its period isn't over yet. */
  | { action: "release" }
  /** Compute the epoch again, if need be from transfers that are read anew, and after a pause that grows with each attempt. */
  | { action: "try again"; readAgain: boolean; pauses: number }
  | { action: "roll over"; periodEnd: bigint }
  /**
   * `over` counts the periods that the order covers. They may turn out to be too many for one epoch.
   * With `onlyIfTooMany`, there is less to pay than the minimum. Waiting for more can only help
   * while another period fits, so when they don't, those that fit get their part right away.
   */
  | { action: "build"; order: EpochOrder; over: bigint; onlyIfTooMany: boolean };

/** These last until somebody allows another proposal: the issuer by signature, or an operator. */
const NEEDS_RELEASE: readonly (string | null)[] = ["CANCELLED_BY_ISSUER", "ATTESTER_REJECTED"];

/** Whether the job has already dealt with the cancelled epoch `id`, so that another may follow. */
function isReleased(job: Job | null, id: bigint): boolean {
  if (job?.epochId !== Number(id)) return false;
  return job.state === "building" || job.state === "rolled_over" || (job.state === "held" && !NEEDS_RELEASE.includes(job.lastErrorCode));
}

export function poolOf(available: bigint, maxPool: bigint): bigint {
  return available < maxPool ? available : maxPool;
}

export function plan(input: PlanInput): Plan {
  const { state, job, cancellation, policy, chainId, safeTime, maxPool } = input;
  const { last, nextPeriodStart } = state;
  if (last?.status === "Stale") return { action: "cancel", epochId: last.id };
  if (last?.status === "Proposed" || last?.status === "Review") return { action: "wait" };
  if (last?.status === "Cancelled" && !isReleased(job, last.id)) {
    if (cancellation === null) return { action: "wait" };
    if (cancellation.by === "issuer") {
      return { action: "hold", code: "CANCELLED_BY_ISSUER", reason: `the issuer cancelled epoch ${last.id}` };
    }
    // Whoever else has our key can do that to every epoch, and each new one costs gas. So they come later and later.
    if (cancellation.by === "publisher" && cancellation.strange > 0) return { action: "try again", readAgain: false, pauses: cancellation.strange - 1 };
    if (cancellation.by === "attester") {
      const { about, forMoney, rejections, unexplained } = cancellation;
      // Anybody can force ether into a distributor around a proposal. It costs them half a percent of
      // the pool each time, and the next proposal pays it out, so nobody has to allow another one.
      if (about === "money") return { action: "try again", readAgain: false, pauses: forMoney - 1 };
      if (rejections < 2) return { action: "try again", readAgain: about === "transfers", pauses: 0 };
      const reason = `the attester rejected ${rejections} proposals for this period${unexplained === 0 ? "" : `, ${unexplained} of them without a record of its checks`}`;
      return { action: "hold", code: "ATTESTER_REJECTED", reason };
    }
  }

  const policyHash = policyHashFor(state, nextPeriodStart);
  if (policy === null) return { action: "hold", code: "POLICY_UNKNOWN", reason: `nobody has published the file of policy ${policyHash}` };
  if (policy.asset !== state.asset || policy.chainId !== String(chainId)) {
    const reason = `the policy names asset ${policy.asset} on chain ${policy.chainId}, the distributor pays ${state.asset} on chain ${chainId}`;
    return { action: "hold", code: "POLICY_MISMATCH", reason };
  }
  const period = nextPeriod({ nextStart: nextPeriodStart, safeTime, period: BigInt(policy.periodSeconds) });
  if (period === null) {
    // Somebody has uploaded the file of the rules, or the issuer went back to rules with a longer period.
    const isSolved = job?.state === "held" && (job.periodEnd ?? 0n) <= safeTime;
    return { action: isSolved ? "release" : "wait" };
  }
  // A period that had too little to pay is looked at again once the one after it has ended.
  if (job?.state === "rolled_over" && job.periodEnd === period.end) return { action: "wait" };
  const pool = poolOf(state.available, maxPool);
  const isTooLittle = pool < BigInt(policy.minPool) && !isLastBeforeNewRules(state, period);
  const canBeTooMany = policy.mode === "holders-twab" && period.covered > 1;
  if (pool === 0n || (isTooLittle && !canBeTooMany)) return { action: "roll over", periodEnd: period.end };
  return {
    action: "build",
    over: BigInt(period.covered),
    onlyIfTooMany: isTooLittle,
    order: {
      distributor: state.address, epochId: (last?.id ?? 0n) + 1n, policy, policyHash, periodStart: period.start, periodEnd: period.end, pool,
    },
  };
}
