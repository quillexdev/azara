import type { ReactNode } from "react";
import { cx } from "@/lib/classes.ts";

export type Column<Row> = {
  header: string;
  cell: (row: Row) => ReactNode;
  /** Numbers and dates line up at the right edge, and stay on one line. */
  isNumber?: boolean;
  /** On a phone this cell heads its entry and shows no label. Usually the first column. */
  isTitle?: boolean;
};

type Props<Row> = {
  /** Says what the table shows. Only assistive technology reads it, the page needs its own heading. */
  caption: string;
  columns: readonly Column<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string | number;
  /** For rows that need more than the 592 px of the smallest tablet: they stay a list up to 768 px. */
  isWide?: boolean;
  /** For titles with notes below them: the other cells stand next to the title, and not in the middle of the row. */
  hasNotes?: boolean;
};

/**
 * A real table that turns into a list of entries on screens below 640 px. The roles are written
 * out because browsers forget them once a table is no longer laid out as one. A long name breaks
 * anywhere, or it would make the table wider than the page. Cells can use `as-list:` too.
 */
export function DataTable<Row>({ caption, columns, rows, rowKey, isWide = false, hasNotes = false }: Props<Row>) {
  return (
    <table className="w-full border-collapse text-15 as-list:block" data-wide={isWide || undefined} role="table">
      <caption className="sr-only">{caption}</caption>
      <thead className="as-list:sr-only" role="rowgroup">
        <tr className="border-b border-line-strong" role="row">
          {columns.map(({ header, isNumber = false }) => (
            <th
              className={cx("py-2 pr-4 align-bottom font-medium text-muted last:pr-0 lg:pr-6", isNumber ? "text-right" : "text-left")}
              key={header}
              role="columnheader"
              scope="col"
            >
              {header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="as-list:block" role="rowgroup">
        {rows.map((row) => (
          <tr
            className={cx("border-b border-line as-list:block as-list:py-3 as-list:first:border-t", hasNotes && "align-top")}
            key={rowKey(row)}
            role="row"
          >
            {columns.map(({ header, cell, isNumber = false, isTitle = false }) => (
              <td
                className={cx(
                  "h-13 py-1 pr-4 wrap-anywhere last:pr-0 lg:pr-6 as-list:flex as-list:h-auto as-list:min-h-8 as-list:items-center as-list:justify-between as-list:gap-4 as-list:p-0",
                  isNumber && "text-right whitespace-nowrap as-list:text-left as-list:whitespace-normal",
                )}
                key={header}
                role="cell"
              >
                {!isTitle && (
                  <span aria-hidden="true" className="hidden shrink-0 text-muted as-list:block">
                    {header}
                  </span>
                )}
                <div
                  className={cx(
                    "min-w-0",
                    !isTitle && "as-list:text-right",
                    !isTitle && hasNotes && "grid min-h-11 content-center as-list:block as-list:min-h-0",
                    !isTitle && hasNotes && (isNumber ? "justify-items-end" : "justify-items-start"),
                  )}
                >
                  {cell(row)}
                </div>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
