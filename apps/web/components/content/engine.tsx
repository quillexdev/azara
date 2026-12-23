// What the running engine of the attester reports about itself, for the texts of content/. Nothing else
// may be claimed about it. See docs/05 section 7.
import { cache } from "react";
import { DataTable } from "@/components/ui/data-table.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { StatusTag } from "@/components/ui/status-tag.tsx";
import { api } from "@/lib/api.ts";
import { firstAnswer } from "@/lib/first-answer.ts";
import { ENGINE_TEXT } from "./values.ts";

const STATUS_SECONDS = 10;

const getStatus = cache(async () => (await firstAnswer(api.status, { revalidate: STATUS_SECONDS })).data);

export async function EngineStatement() {
  const status = await getStatus();
  return status === null ? "We can't load right now which engine this is." : ENGINE_TEXT[status.engine.level];
}

export async function EngineProperties() {
  const status = await getStatus();
  if (status === null) return <ErrorState />;
  // The API claims nothing about an engine whose report it can't read.
  if (status.engine.properties.length === 0) return <p className="my-4">The running engine hasn&apos;t reported its properties.</p>;
  return (
    <div className="my-6">
      <DataTable
        caption="Properties of the second engine"
        columns={[
          { header: "Property", isTitle: true, cell: ({ statement }) => <span className="block sm:py-1">{statement}</span> },
          {
            header: "How\u00a0we\u00a0know",
            cell: ({ status: how }) =>
              how === "proved" ? (
                <StatusTag glyph="full" tone="leaf">
                  Proved
                </StatusTag>
              ) : (
                <StatusTag glyph="outline" tone="neutral">
                  Tested
                </StatusTag>
              ),
          },
        ]}
        rowKey={({ id }) => id}
        rows={status.engine.properties}
      />
    </div>
  );
}
