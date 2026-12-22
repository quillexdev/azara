// The list of all endpoints, from the document that the API writes about itself. See content/README.md.
import { DataTable } from "@/components/ui/data-table.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { api } from "@/lib/api.ts";
import { settings } from "@/lib/config.ts";
import { Breakable } from "./network.tsx";
import { endpointsOf } from "./values.ts";

const DOCUMENT_SECONDS = 3_600;
/** The text around it doesn't wait longer for an answer. */
const PATIENCE_MS = 2_500;

export async function Endpoints() {
  const endpoints = await api
    .openapi({ revalidate: DOCUMENT_SECONDS, signal: AbortSignal.timeout(PATIENCE_MS) })
    .then(({ paths }) => endpointsOf(paths))
    .catch((error: unknown) => {
      console.error("the list of endpoints could not be loaded:", error);
      return null;
    });
  if (endpoints === null) return <ErrorState />;
  return (
    <div className="my-6">
      <DataTable
        caption="All endpoints"
        columns={[
          {
            header: "Request", isTitle: true,
            cell: ({ method, path }) => (
              <code className="font-mono">
                <span className="text-muted">{method}</span> <Breakable text={path} />
              </code>
            ),
          },
          { header: "Answer", cell: ({ summary }) => summary },
        ]}
        rowKey={({ method, path }) => `${method} ${path}`}
        // It only exists on the way to mainnet, so production answers that there is no such page.
        rows={endpoints.filter(({ path }) => path !== "/v1/launch" || settings.env !== "production")}
      />
    </div>
  );
}
