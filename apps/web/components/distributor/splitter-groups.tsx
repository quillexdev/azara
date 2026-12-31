import type { DistributorResponse } from "@azara/protocol/api";
import { groupSplitters } from "./own-splitter.ts";
import { Splitters } from "./splitters.tsx";

/** The API lists no more of them, and leaves out those that have received the least. */
const MOST_LISTED = 20;

export function SplitterGroups({ distributor }: { distributor: DistributorResponse }) {
  const { asset, splitters } = distributor;
  const { own, others } = groupSplitters(distributor);
  return (
    <div className="grid grid-cols-1 gap-12">
      {own.length > 0 && <Splitters asset={asset} caption="Splitters" splitters={own} />}
      {others.length > 0 && (
        <div className="grid grid-cols-1 gap-6">
          <div className="grid grid-cols-1 gap-2">
            <h3 className="text-21">Created later</h3>
            <p className="max-w-measure text-muted">
              Anyone can create a splitter for any distributor, so these may not belong to the issuer. Most of what is sent there may
              go to somebody else.
              {splitters.length >= MOST_LISTED && " Only the ones that have received the most are listed."}
            </p>
          </div>
          <Splitters asset={asset} caption="Splitters created later" splitters={others} />
        </div>
      )}
    </div>
  );
}
