"use client";

import { ErrorState } from "@/components/ui/error-state.tsx";
import { useDraft } from "@/lib/policy-form/draft.ts";
import { useSite } from "@/lib/use-site.ts";
import { Created } from "./created.tsx";
import { Wizard } from "./wizard.tsx";

/** The five steps, and what comes after them. `at` is the time on the chain when the server made this page. */
export function CreatePage({ at }: { at: number }) {
  const { config } = useSite();
  const { sent } = useDraft();
  if (config !== null && sent?.isCreated === true) return <Created config={config} sent={sent} />;
  return (
    <>
      <div className="grid gap-3">
        <h1 className="text-38">Create a distributor</h1>
        <p className="max-w-measure text-muted">Five steps lead to your own contract. Nothing is sent before the last one.</p>
      </div>
      {config === null ? <ErrorState /> : <Wizard at={at} config={config} />}
    </>
  );
}
