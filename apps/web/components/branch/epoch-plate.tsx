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
          <Link className="text-link font-medium" href={epochPage(distributor, id)}>
            {`Epoch ${id} of ${distributorName ?? shortHex(distributor)}`}
          </Link>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-15 [&_dt]:text-muted">
            <dt>Period</dt>
            <dd>{`${dayText(periodStart)} to ${dayText(periodEnd)}`}</dd>
            <dt>Pool</dt>
            <dd>
              <Amount asset={asset} value={pool} />
            </dd>
            <dt>Recipients</dt>
            <dd>{countText(recipients)}</dd>
          </dl>
        </>
      }
    >
      <BranchView branch={branch} />
    </Plate>
  );
}
