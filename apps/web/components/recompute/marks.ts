// How far each step of a recompute has come, for the list of steps and for the drawing.
import type { Recompute } from "@/components/branch/branch.ts";
import type { Explanation } from "@/lib/errors.ts";
import { differences } from "@/lib/recompute/compare.ts";
import type { Outcome, Report, Step } from "@/lib/recompute/run.ts";
import { stepsOf } from "@/lib/recompute/words.ts";

export type RecomputeState =
  | { phase: "idle" }
  | { phase: "running"; isFile: boolean; report: Report | null }
  | { phase: "done"; isFile: boolean; report: Report | null; outcome: Outcome }
  | { phase: "failed"; isFile: boolean; report: Report | null; explanation: Explanation };

export type Mark = "upcoming" | "active" | "done" | "wrong";

/** In the order of the steps. */
export function marksOf(state: RecomputeState): Mark[] {
  if (state.phase === "idle") return stepsOf(false).map(() => "upcoming");
  const steps = stepsOf(state.isFile);
  // Before the first report the code for it is still loading.
  const at = state.report === null ? 0 : steps.indexOf(state.report.step);
  const isFinished = state.phase === "done" && state.outcome.kind === "computed" && state.outcome.refused === null;
  const wrong = state.phase === "done" ? wrongSteps(state.outcome) : [];
  const isUncompared = state.phase === "done" && state.outcome.kind === "computed" && state.outcome.comparisons === null;
  return steps.map((step, index) => {
    if (wrong.includes(step)) return "wrong";
    // The chain doesn't know the epoch, so there is no hash that this one could have matched.
    if (step === "hash" && isUncompared) return "upcoming";
    if (isFinished || index < at) return "done";
    if (index > at) return "upcoming";
    return state.phase === "running" ? "active" : "wrong";
  });
}

function wrongSteps(outcome: Outcome): Step[] {
  if (outcome.kind !== "computed") return [];
  const wrong = differences(outcome.comparisons ?? []).map(({ value }) => value);
  return [
    ...(wrong.includes("hash") ? ["hash" as const] : []),
    ...(outcome.refused !== null ? ["compute" as const] : []),
    // Everything that isn't the hash belongs to the result.
    ...(wrong.some((value) => value !== "hash") ? ["tree" as const] : []),
  ];
}

/** Null while the drawing shows the epoch itself. */
export function drawnOf(state: RecomputeState): Recompute | null {
  switch (state.phase) {
    case "idle":
    case "failed":
      return null;
    case "running":
      return state.report?.drawn ?? { leaves: 0, tree: 0, isMatch: null };
    case "done":
      if (state.outcome.kind !== "computed" || state.outcome.isMatch === null) return null;
      return { ...(state.report?.drawn ?? { leaves: 0, tree: 0 }), isMatch: state.outcome.isMatch };
  }
}
