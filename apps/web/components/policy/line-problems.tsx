import { countOf } from "@/lib/format.ts";
import { lineText } from "@/lib/policy-form/lines.ts";
import type { LineProblem } from "@/lib/policy-form/lines.ts";

const SHOWN = 8;

/** Every line that needs attention. A single one already stands next to its field. */
export function LineProblems({ problems }: { problems: readonly LineProblem[] }) {
  if (problems.length < 2) return null;
  const hidden = problems.length - SHOWN;
  return (
    <ul className="grid gap-1 text-15 wrap-anywhere">
      {problems.slice(0, SHOWN).map((problem) => <li key={`${problem.line} ${problem.reason}`}>{lineText(problem)}</li>)}
      {hidden > 0 && <li className="text-muted">And {countOf(hidden, "more line", "more lines")}.</li>}
    </ul>
  );
}
