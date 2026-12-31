"use client";

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { cx } from "@/lib/classes.ts";
import { CheckIcon } from "./icons.tsx";

type Props = {
  /** The names of all steps, in order. */
  steps: readonly string[];
  /** Position of the step that is open. */
  current: number;
  /** Going back is always possible. Going ahead is up to the form. */
  onGoTo: (step: number) => void;
  /** What has been entered so far. In a wide window it stays in sight while a step scrolls. */
  summary: ReactNode;
  /** The fields of the open step, ending with its buttons. */
  children: ReactNode;
};

/**
 * A form in steps, the last of which shows everything once more. The heading of a step gets the focus
 * when the step opens.
 */
export function StepWizard({ steps, current, onGoTo, summary, children }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(current);

  useEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    heading.current?.focus();
  }, [current]);

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-12">
      <div className="min-w-0">
        {/* From 704 px on, all five names of the create page fit in one line. */}
        <ol aria-label="Steps" className="mb-8 flex gap-2 sm:gap-4">
          {steps.map((step, index) => (
            <li
              aria-current={index === current ? "step" : undefined}
              className={cx(
                "flex-1 border-t-2",
                index <= current ? "border-leaf" : "border-line",
                index === current ? "font-medium" : "text-muted",
              )}
              key={step}
            >
              {index < current ? (
                <button
                  className="flex min-h-11 w-full items-center gap-1 text-left text-15 text-leaf hover:underline"
                  onClick={() => {
                    onGoTo(index);
                  }}
                  type="button"
                >
                  <CheckIcon className="size-4" />
                  <span className="max-[44rem]:sr-only">{step}</span>
                </button>
              ) : (
                <span className="flex min-h-11 items-center text-15">
                  <span className="min-[44rem]:hidden">{index + 1}</span>
                  <span className="max-[44rem]:sr-only">{step}</span>
                </span>
              )}
            </li>
          ))}
        </ol>
        <h2 className="mb-6 text-28 focus-visible:outline-none" ref={heading} tabIndex={-1}>
          {steps[current]}
          <span className="sr-only">{`, step ${current + 1} of ${steps.length}`}</span>
        </h2>
        {children}
      </div>
      {/* Below the last step it would only repeat what stands above. */}
      <aside
        aria-label="Summary"
        className={cx("border-line max-lg:border-t max-lg:pt-6 lg:border-l lg:pl-8", current === steps.length - 1 && "max-lg:hidden")}
      >
        <div className="lg:sticky lg:top-8">{summary}</div>
      </aside>
    </div>
  );
}
