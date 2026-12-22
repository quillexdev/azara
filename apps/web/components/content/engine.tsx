// What the running engine of the attester reports about itself, for the texts of content/. Nothing else
// may be claimed about it. See docs/05 section 7.
import type { Verdict } from "@azara/protocol/api";
import { cache } from "react";
import { DataTable } from "@/components/ui/data-table.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { StatusTag } from "@/components/ui/status-tag.tsx";
import { api } from "@/lib/api.ts";
import { ENGINE_TEXT } from "./values.ts";

const STATUS_SECONDS = 10;
/** The text around it doesn't wait longer for an answer. */
const PATIENCE_MS = 2_500;

const getEngine = cache(async (): Promise<Verdict | null> => {
  try {
    return (await api.status({ revalidate: STATUS_SECONDS, signal: AbortSignal.timeout(PATIENCE_MS) })).engine;
  } catch (error) {
    console.error("the status of the engine could not be loaded:", error);
    return null;
  }
});

export async function EngineStatement() {
  const engine = await getEngine();
  return engine === null ? "We can't load right now which engine this is." : ENGINE_TEXT[engine.level];
}

export async function EngineProperties() {
  const engine = await getEngine();
  if (engine === null) return <ErrorState />;
  return (
    <div className="my-6">
      <DataTable
        caption="Properties of the second engine"
        columns={[
          { header: "Property", isTitle: true, cell: ({ statement }) => statement },
          {
            header: "How we know",
            cell: ({ status }) =>
              status === "proved" ? (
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
        rows={engine.properties}
      />
    </div>
  );
}
