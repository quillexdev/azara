import type { ReactNode } from "react";
import { cx } from "@/lib/classes.ts";
import { ExternalIcon } from "./icons.tsx";

/**
 * A link that leaves this site. The arrow says so, and the new page can't reach back into this one.
 * Strangers choose some of these addresses, so whatever isn't a website stays plain text.
 */
export function ExternalLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  if (!/^https?:\/\//i.test(href)) return <span className={className}>{children}</span>;
  return (
    <a className={cx("text-link", className)} href={href} rel="noopener noreferrer" target="_blank">
      {children}
      {/* The word joiner keeps the arrow on the line of the last word. */}
      <span className="whitespace-nowrap">
        {"\u2060"}
        <ExternalIcon className="ml-0.5 inline size-[1em] align-[-0.1em]" />
      </span>
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
