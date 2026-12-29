import type { ReactNode } from "react";

/**
 * A table whose rows stack where it is narrow. The roles keep it a table for a
 * screen reader once CSS has changed how its parts are displayed.
 */
export function DocTable({
  label,
  head,
  widths = [],
  rows,
}: {
  label?: string;
  head: string[];
  /** A class for each column, for tables that should line up with each other. */
  widths?: string[];
  rows: ReactNode[][];
}) {
  return (
    <div className="@container min-w-0">
      <table
        role="table"
        aria-label={label}
        className="w-full text-left text-body-sm @max-xl:block"
      >
        <thead role="rowgroup" className="@max-xl:sr-only">
          <tr role="row" className="border-b border-outline">
            {head.map((title, i) => (
              <th
                key={title}
                role="columnheader"
                scope="col"
                className={`pr-stack-md pb-stack-sm font-semibold ${widths[i] ?? ""}`}
              >
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className="@max-xl:block">
          {rows.map(([first, ...rest], i) => (
            <tr
              key={i}
              role="row"
              className="border-b border-outline-variant align-top @max-xl:flex @max-xl:flex-col @max-xl:gap-1 @max-xl:py-stack-md"
            >
              <th
                role="rowheader"
                scope="row"
                className="py-stack-sm pr-stack-md font-medium @max-xl:p-0"
              >
                {first}
              </th>
              {rest.map((cell, j) => (
                <td
                  key={j}
                  role="cell"
                  className="py-stack-sm pr-stack-md last:pr-0 @max-xl:p-0 @max-xl:empty:hidden"
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
