// The list of all endpoints, from the document that the API writes about itself. See content/README.md.
import { DataTable } from "@/components/ui/data-table.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { api } from "@/lib/api.ts";
import { settings } from "@/lib/config.ts";
import { firstAnswer } from "@/lib/first-answer.ts";
import { Breakable } from "./network.tsx";
import { endpointsOf } from "./values.ts";

const DOCUMENT_SECONDS = 3_600;

export async function Endpoints() {
  const { data: document } = await firstAnswer(api.openapi, { revalidate: DOCUMENT_SECONDS });
  if (document === null) return <ErrorState />;
  // The launch only exists on the way to mainnet. Production answers that there is no such page.
  const endpoints = endpointsOf(document.paths).filter(({ path }) => path !== "/v1/launch" || settings.env !== "production");
  return (
    <div className="my-6">
      <DataTable
        caption="All endpoints"
        columns={[
          {
            header: "Request", isTitle: true,
            cell: ({ method, path }) => (
              <code className="block font-mono sm:py-1.5">
                <span className="text-muted">{method}</span> <Breakable text={path} />
              </code>
            ),
          },
          { header: "Answer", cell: ({ summary }) => <span className="block sm:py-1.5">{summary}</span> },
        ]}
        rowKey={({ method, path }) => `${method} ${path}`}
        rows={endpoints}
      />
    </div>
  );
}
