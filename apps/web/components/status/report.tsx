// The frame of a page that reports how things are: /status and /launch.
import type { ReactNode } from "react";

export function Report({ children }: { children: ReactNode }) {
  return <div className="page-width grid gap-18 py-12 lg:py-18">{children}</div>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid content-start gap-4">
      <h2 className="text-28">{title}</h2>
      {children}
    </section>
  );
}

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
