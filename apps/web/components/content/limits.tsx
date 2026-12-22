// The times and limits of this network, for the texts of content/. See content/README.md.
import { DataTable } from "@/components/ui/data-table.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { amountText } from "@/lib/format.ts";
import { getSite } from "@/lib/site.ts";
import { VALUES } from "./values.ts";

const showing = (read: (typeof VALUES)[keyof typeof VALUES]) =>
  async function LiveValue() {
    return read((await getSite()).config);
  };

export const Assets = showing(VALUES.assets);
export const Periods = showing(VALUES.periods);
export const RoleDelay = showing(VALUES.roleDelay);
export const StaleAfter = showing(VALUES.staleAfter);
export const ReviewRange = showing(VALUES.reviewRange);
export const ClaimWindowRange = showing(VALUES.claimWindowRange);

export async function PoolLimits() {
  const { config } = await getSite();
  if (config === null) return <ErrorState />;
  return (
    <div className="my-6">
      <DataTable
        caption="The most that one epoch pays out"
        columns={[
          { header: "Asset", isTitle: true, cell: ({ symbol }) => symbol },
          {
            header: "Most that one epoch pays out", isNumber: true,
            cell: ({ maxPool, decimals, symbol }) => `${amountText(maxPool, decimals).exact} ${symbol}`,
          },
        ]}
        rowKey={({ address }) => address}
        rows={config.assets}
      />
    </div>
  );
}
