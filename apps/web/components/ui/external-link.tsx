import type { ReactNode } from "react";
import { cx } from "@/lib/classes.ts";
import { ExternalIcon } from "./icons.tsx";

/** A link that leaves this site. The arrow says so, and the new page can't reach back into this one. */
export function ExternalLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <a className={cx("text-link", className)} href={href} rel="noopener noreferrer" target="_blank">
      {children}
      <ExternalIcon className="ml-0.5 inline size-[1em] align-[-0.1em]" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
