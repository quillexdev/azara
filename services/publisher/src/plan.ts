// Decides what to do next for one distributor. Nothing here reads or writes anything, so
// every rule can be tested on its own. See docs/06 section 5.
import { policyHashFor } from "@azara/chain/distributor";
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
  /** How many proposals for the same period the attester has cancelled so far. */
  rejections: number;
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
  /** Forget the transfers that the rejected epoch was computed from. */
  | { action: "read again" }
  | { action: "roll over"; periodEnd: bigint }
  /** `over` counts the periods that the order covers. They may turn out to be too many for one epoch. */
  | { action: "build"; order: EpochOrder; over: bigint };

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
    if (cancellation.by === "attester") {
      if (cancellation.rejections < 2) return { action: "read again" };
      return { action: "hold", code: "ATTESTER_REJECTED", reason: `the attester rejected ${cancellation.rejections} proposals for this period` };
    }
  }

  const policyHash = policyHashFor(state, nextPeriodStart);
  if (policy === null) return { action: "hold", code: "POLICY_UNKNOWN", reason: `nobody has published the file of policy ${policyHash}` };
  if (policy.asset !== state.asset || policy.chainId !== String(chainId)) {
    const reason = `the policy names asset ${policy.asset} on chain ${policy.chainId}, the distributor pays ${state.asset} on chain ${chainId}`;
    return { action: "hold", code: "POLICY_MISMATCH", reason };
  }
  const period = nextPeriod({ nextStart: nextPeriodStart, safeTime, period: BigInt(policy.periodSeconds) });
  if (period === null) return { action: "wait" };
  // A period that had too little to pay is looked at again once the one after it has ended.
  if (job?.state === "rolled_over" && job.periodEnd === period.end) return { action: "wait" };
  const pool = poolOf(state.available, maxPool);
  if (pool === 0n || pool < BigInt(policy.minPool)) return { action: "roll over", periodEnd: period.end };
  return {
    action: "build",
    over: BigInt(period.covered),
    order: {
      distributor: state.address, epochId: (last?.id ?? 0n) + 1n, policy, policyHash, periodStart: period.start, periodEnd: period.end, pool,
    },
  };
}
