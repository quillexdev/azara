"use client";

import { LeafGlyph } from "@/components/ui/leaf-glyph.tsx";
import type { GlyphKind } from "@/components/ui/leaf-glyph.tsx";
import { Progress } from "@/components/ui/progress.tsx";
import { cx } from "@/lib/classes.ts";
import type { Report } from "@/lib/recompute/run.ts";
import { stepsOf, stepText, verdictOf } from "@/lib/recompute/words.ts";
import { marksOf } from "./marks.ts";
import type { Mark, RecomputeState } from "./marks.ts";

const GLYPHS: Record<Mark, GlyphKind> = { upcoming: "outline", active: "half", done: "full", wrong: "cross" };
const COLOURS: Record<Mark, string> = { upcoming: "text-line-strong", active: "text-leaf", done: "text-leaf", wrong: "text-danger" };
/** For those who can't see the sign. */
const WORDS: Record<Mark, string> = { upcoming: "", active: ", in progress", done: ", done", wrong: ", failed" };

type Props = {
  state: RecomputeState;
  /** What the API says about the epoch, until the chain has said it. */
  expected: Pick<Report, "bytes" | "payouts">;
};

/** All steps from the start, so that everybody sees what is going to happen, and nothing jumps. */
export function RecomputeSteps({ state, expected }: Props) {
  const isFile = state.phase !== "idle" && state.isFile;
  const report = state.phase === "idle" ? null : state.report;
  const known = { bytes: report?.bytes ?? expected.bytes, payouts: report?.payouts ?? expected.payouts };
  const marks = marksOf(state);
  const steps = stepsOf(isFile).map((step, index) => ({ step, text: stepText(step, isFile, known), mark: marks[index] ?? "upcoming" }));
  const active = steps.find(({ mark }) => mark === "active");
  return (
    <>
      <ol className="grid grid-cols-1">
        {steps.map(({ step, text, mark }) => (
          <li className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 border-b border-line py-2 first:border-t" key={step}>
            <LeafGlyph className={cx("translate-y-0.5", COLOURS[mark])} kind={GLYPHS[mark]} />
            <span className={cx("flex justify-between gap-3", mark === "upcoming" && "text-muted")}>
              <span>
                {text}
                <span className="sr-only">{WORDS[mark]}</span>
              </span>
              {mark === "active" && report !== null && report.part !== null && <span aria-hidden="true">{Math.floor(report.part * 100)}%</span>}
            </span>
            {/* The line keeps its place, so that the list doesn't grow while it works. */}
            <span className="col-start-2 h-1">
              {mark === "active" && report !== null && report.part !== null && <Progress label={text} part={report.part} />}
            </span>
          </li>
        ))}
      </ol>
      <p aria-live="polite" className="sr-only">
        {active?.text ?? endingOf(state)}
      </p>
    </>
  );
}

/** For those who can't see the result appear below. */
function endingOf(state: RecomputeState): string | null {
  if (state.phase !== "done") return null;
  return state.outcome.kind === "computed" ? `Finished: ${verdictOf(state.outcome, state.isFile).title}` : "Finished";
}
