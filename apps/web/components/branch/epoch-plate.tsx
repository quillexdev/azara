import type { EpochResponse } from "@azara/protocol/api";
import { Amount } from "@/components/ui/amount.tsx";
import { Link } from "@/components/ui/link.tsx";
import { shortAddress } from "@/lib/address.ts";
import { countText, periodText } from "@/lib/format.ts";
import { epochPage } from "@/lib/pages.ts";
import type { Branch } from "./branch.ts";
import { BranchView } from "./branch-view.tsx";
import { Plate } from "./plate.tsx";

/**
 * An epoch for pages that lead to it. The page of the epoch itself uses BranchView directly. Anybody
 * can use any name, so the address always stands next to it.
 */
export function EpochPlate({ epoch, branch }: { epoch: EpochResponse; branch: Branch }) {
  const { id, distributor, distributorName, asset, pool, recipients, periodStart, periodEnd } = epoch;
  return (
    <Plate
      label={
        <>
          <Link className="text-link -my-3 inline-block py-3 font-medium wrap-anywhere" href={epochPage(distributor, id)}>
            {`Epoch ${id} of ${distributorName ?? "distributor"} `}
            <span className="font-mono text-15 font-normal whitespace-nowrap">{shortAddress(distributor)}</span>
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
              <dd>{periodText(periodStart, periodEnd)}</dd>
            </div>
          </dl>
        </>
      }
    >
      <BranchView branch={branch} />
    </Plate>
  );
}
