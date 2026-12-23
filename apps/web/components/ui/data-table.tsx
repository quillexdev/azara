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
};

/**
 * A real table that turns into a list of entries on screens below 640 px. The roles are written
 * out because browsers forget them once a table is no longer laid out as one. A long name breaks
 * anywhere, or it would make the table wider than the page.
 */
export function DataTable<Row>({ caption, columns, rows, rowKey }: Props<Row>) {
  return (
    <table className="w-full border-collapse text-15 max-sm:block" role="table">
      <caption className="sr-only">{caption}</caption>
      <thead className="max-sm:sr-only" role="rowgroup">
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
      <tbody className="max-sm:block" role="rowgroup">
        {rows.map((row) => (
          <tr className="border-b border-line max-sm:block max-sm:py-3 max-sm:first:border-t" key={rowKey(row)} role="row">
            {columns.map(({ header, cell, isNumber = false, isTitle = false }) => (
              <td
                className={cx(
                  "h-13 py-1 pr-4 wrap-anywhere last:pr-0 lg:pr-6 max-sm:flex max-sm:h-auto max-sm:min-h-8 max-sm:items-center max-sm:justify-between max-sm:gap-4 max-sm:p-0",
                  isNumber && "sm:text-right sm:whitespace-nowrap",
                )}
                key={header}
                role="cell"
              >
                {!isTitle && (
                  <span aria-hidden="true" className="shrink-0 text-muted sm:hidden">
                    {header}
                  </span>
                )}
                <div className={cx("min-w-0", !isTitle && "max-sm:text-right")}>{cell(row)}</div>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
