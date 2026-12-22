import type { EpochResponse } from "@azara/protocol/api";
import Link from "next/link";
import { Amount } from "@/components/ui/amount.tsx";
import { countText, dayText, shortHex } from "@/lib/format.ts";
import { epochPage } from "@/lib/pages.ts";
import type { Branch } from "./branch.ts";
import { BranchView } from "./branch-view.tsx";
import { Plate } from "./plate.tsx";

/** An epoch for pages that lead to it. The page of the epoch itself uses BranchView directly. */
export function EpochPlate({ epoch, branch }: { epoch: EpochResponse; branch: Branch }) {
  const { id, distributor, distributorName, asset, pool, recipients, periodStart, periodEnd } = epoch;
  return (
    <Plate
      label={
        <>
          <Link className="text-link font-medium wrap-anywhere" href={epochPage(distributor, id)}>
            {`Epoch ${id} of ${distributorName ?? shortHex(distributor)}`}
          </Link>
          <dl className="mt-2 flex flex-wrap gap-x-8 gap-y-2 text-15 [&_dt]:text-muted">
            <div>
              <dt>Pool</dt>
              <dd>
                <Amount asset={asset} value={pool} />
              </dd>
            </div>
            <div>
              <dt>Recipients</dt>
              <dd>{countText(recipients)}</dd>
            </div>
            <div>
              <dt>Period</dt>
              <dd>{`${dayText(periodStart)} to ${dayText(periodEnd)}`}</dd>
            </div>
          </dl>
        </>
      }
    >
      <BranchView branch={branch} />
    </Plate>
  );
}
