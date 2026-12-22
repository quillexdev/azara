// One epoch as BranchView needs it. Only the server calls `branchOf`, see geometry.ts.
import type { Progress } from "@azara/protocol";
import type { Asset, EpochResponse, PayoutsResponse } from "@azara/protocol/api";
import { layoutBranch } from "./geometry.ts";
import type { BranchLayout, PlacedLeaf } from "./geometry.ts";

/** How many payouts a branch draws. All others together are one bud. */
export const DRAWN_PAYOUTS = 48;

export type BranchLeaf = PlacedLeaf & {
  amount: string;
  isClaimed: boolean;
  /** How many leaves are closer to the tip. */
  fromTip: number;
};

export type Branch = Omit<BranchLayout, "leaves"> &
  Pick<EpochResponse, "id" | "status" | "root" | "recipients"> & {
    asset: Asset;
    /** The largest payout first. */
    leaves: BranchLeaf[];
  };

/** Takes the largest payouts of the epoch, as `api.payouts(…, { limit: DRAWN_PAYOUTS })` returns them. */
export function branchOf(epoch: EpochResponse, payouts: PayoutsResponse["items"]): Branch {
  const { id, status, root, recipients, asset } = epoch;
  const { leaves: placed, ...layout } = layoutBranch(root, payouts, recipients);
  const leaves = payouts.flatMap(({ account, amount, claim }) => {
    const at = placed.findIndex((leaf) => leaf.account === account);
    const leaf = placed[at];
    return leaf === undefined ? [] : [{ ...leaf, amount, isClaimed: claim !== null, fromTip: placed.length - 1 - at }];
  });
  return { ...layout, id, status, root, recipients, asset, leaves };
}

/** How far a recompute in this browser has come, for BranchView. */
export type Recompute = {
  /** From 0 to 1. The leaves fill up from the tip to the base. */
  leaves: number;
  /** From 0 to 1. The stem thickens towards the base. */
  tree: number;
  /** Null until the root is known. */
  isMatch: boolean | null;
};

/** Translates what `computeEpoch` reports. */
export function recomputeOf({ stage, done, of }: Progress): Recompute {
  const part = of === 0 ? 1 : done / of;
  if (stage === "tree") return { leaves: 1, tree: part, isMatch: null };
  return { leaves: stage === "leaves" ? part : 0, tree: 0, isMatch: null };
}
