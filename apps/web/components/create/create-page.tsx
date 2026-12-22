"use client";

import { useEffect, useRef } from "react";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { useDraft } from "@/lib/policy-form/draft.ts";
import { useSite } from "@/lib/use-site.ts";
import { Created } from "./created.tsx";
import { Wizard } from "./wizard.tsx";

/** The five steps, and what comes after them. `at` is the time on the chain when the server made this page. */
export function CreatePage({ at }: { at: number }) {
  const { config } = useSite();
  const { sent } = useDraft();
  const isDone = config !== null && sent?.isCreated === true;
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(isDone);
  // The steps give way to the result, and later to new steps. Each time the reader starts at the top.
  useEffect(() => {
    if (shown.current === isDone) return;
    shown.current = isDone;
    heading.current?.focus();
  }, [isDone]);

  if (isDone) return <Created config={config} heading={heading} sent={sent} />;
  return (
    <>
      <div className="grid gap-3">
        <h1 className="text-38 focus-visible:outline-none" ref={heading} tabIndex={-1}>Create a distributor</h1>
        <p className="max-w-measure text-muted">Five steps lead to your own contract. Nothing is sent before the last one.</p>
      </div>
      {config === null ? <ErrorState /> : <Wizard at={at} config={config} />}
    </>
  );
}
