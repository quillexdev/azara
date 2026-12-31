import type { ReactNode } from "react";

/** What somebody has to know about a distributor before anything else. It can't be closed. */
export function Notice({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="grid grid-cols-1 gap-2 border-l-4 border-warn pl-4 sm:pl-6">
      <h2 className="max-w-measure text-21 wrap-anywhere">{title}</h2>
      {children}
    </section>
  );
}
