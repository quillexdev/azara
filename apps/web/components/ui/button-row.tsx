import type { ReactNode } from "react";

/**
 * A button and those that go with it, such as `Back`. The first one can bring the reason why it doesn't
 * work now. That stands below the whole row, so the others keep their place beside the button.
 */
export function ButtonRow({ children }: { children: ReactNode }) {
  // Without their boxes, the button and its reason become parts of this row, and the reason fills a line of its own.
  return (
    <div className="flex max-w-measure flex-wrap items-start gap-3 [&_div]:contents [&_p]:order-last [&_p]:basis-full">{children}</div>
  );
}
