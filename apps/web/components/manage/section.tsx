import type { ReactNode } from "react";

/** One thing that can be changed: its name on the left, and all about it on the right. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid grid-cols-1 gap-x-12 gap-y-4 border-t border-line py-8 lg:grid-cols-[1fr_2fr]">
      <h2 className="text-21">{title}</h2>
      <div className="grid grid-cols-1 justify-items-start gap-4">{children}</div>
    </section>
  );
}
