import type { ReactNode } from "react";
import { cx } from "@/lib/classes.ts";

export type DiffRow = {
  label: string;
  /** Stands there instead of the label, for example an address that can be copied. */
  content?: ReactNode;
  before: ReactNode;
  after: ReactNode;
  hasChanged: boolean;
};

type Props = {
  caption: string;
  /** Without it, only assistive technology reads the caption. */
  hasTitle?: boolean;
  /** What each row is about. */
  itemLabel?: string;
  beforeLabel?: string;
  afterLabel?: string;
  /** Every row is a change, and the caption says so. */
  isAllChanged?: boolean;
  rows: readonly DiffRow[];
};

/** Old and new side by side. What changes carries the word `Changed`, not only a colour. */
export function DiffTable({
  caption, hasTitle = false, itemLabel = "Rule", beforeLabel = "Now", afterLabel = "After the change", isAllChanged = false, rows,
}: Props) {
  return (
    <table className="w-full border-collapse text-15 max-sm:block" role="table">
      <caption className={hasTitle ? "pb-2 text-left text-17 font-medium max-sm:block" : "sr-only"}>{caption}</caption>
      <thead className="max-sm:sr-only" role="rowgroup">
        <tr className="border-b border-line-strong text-left text-muted" role="row">
          {[itemLabel, beforeLabel, afterLabel].map((header) => (
            // The same widths in every one of them, because two can stand below each other.
            <th className="w-3/10 py-2 pr-6 font-medium whitespace-nowrap first:w-2/5 last:pr-0" key={header} role="columnheader" scope="col">
              {header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="max-sm:block" role="rowgroup">
        {rows.map(({ label, content = label, before, after, hasChanged }) => (
          <tr className="border-b border-line align-baseline max-sm:grid max-sm:gap-1 max-sm:py-3" key={label} role="row">
            <th className="py-3 pr-6 text-left font-medium max-sm:p-0" role="rowheader" scope="row">
              {content}
              {hasChanged && !isAllChanged && <span className="ml-2 font-normal text-warn">Changed</span>}
            </th>
            <DiffCell isMuted={hasChanged} label={beforeLabel}>
              {before}
            </DiffCell>
            <DiffCell isMuted={!hasChanged} label={afterLabel}>
              {after}
            </DiffCell>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function DiffCell({ label, isMuted, children }: { label: string; isMuted: boolean; children: ReactNode }) {
  return (
    <td
      className={cx(
        "py-3 pr-6 wrap-anywhere last:pr-0 max-sm:flex max-sm:items-baseline max-sm:gap-4 max-sm:p-0 max-[22rem]:flex-col max-[22rem]:gap-0",
        isMuted && "text-muted",
      )}
      role="cell"
    >
      <span aria-hidden="true" className="w-32 shrink-0 text-muted sm:hidden">
        {label}
      </span>
      <div className="min-w-0">{children}</div>
    </td>
  );
}
