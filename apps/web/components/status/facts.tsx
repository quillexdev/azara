import type { ReactNode } from "react";

/** A list of names and values, with a line below each pair. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="border-t border-line text-15">{children}</dl>;
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b border-line py-2">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}
