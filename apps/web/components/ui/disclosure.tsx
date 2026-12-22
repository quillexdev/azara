import type { ReactNode } from "react";
import { ChevronIcon } from "./icons.tsx";

/** Details that few readers need, one tap away. Works without JavaScript. */
export function Disclosure({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="group/details">
      <summary className="flex min-h-11 w-fit list-none items-center gap-1 rounded-control font-medium text-leaf hover:underline [&::-webkit-details-marker]:hidden">
        {summary}
        <ChevronIcon className="transition-transform group-open/details:rotate-180" />
      </summary>
      <div className="pt-2 pb-4">{children}</div>
    </details>
  );
}
