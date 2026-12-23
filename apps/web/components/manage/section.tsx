"use client";

import type { ReactNode } from "react";
import { useKeptFocus } from "@/lib/use-kept-focus.ts";

/** One thing that can be changed: its name on the left, and all about it on the right. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  const { heading, onFocus } = useKeptFocus();
  return (
    <section className="grid grid-cols-1 gap-x-12 gap-y-4 border-t border-line py-8 lg:grid-cols-[1fr_2fr]" onFocus={onFocus}>
      <h2 className="text-21 focus-visible:outline-none" ref={heading} tabIndex={-1}>{title}</h2>
      <div className="grid grid-cols-1 justify-items-start gap-4">{children}</div>
    </section>
  );
}

/** A change that is on its way, together with the button that takes it back. */
export function Pending({ children }: { children: ReactNode }) {
  return <div className="grid w-full grid-cols-1 gap-4 border-l-4 border-warn pl-4 sm:pl-6">{children}</div>;
}
