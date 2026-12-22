import type { EpochResponse } from "@azara/protocol/api";
import Link from "next/link";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { PAGES, to } from "@/lib/pages.ts";

/** Why an epoch can't be recomputed with a ledger from Azara, and what somebody can do about it. */
export function NoLedger({ epoch: { distributor, id, status, dataUri }, isServed }: { epoch: EpochResponse; isServed: boolean }) {
  if (isServed && status === "cancelled") {
    return (
      <p className="max-w-measure">
        Azara no longer has the ledger of this epoch. After an epoch is cancelled and its period is proposed again, only the ledger of the
        newer epoch is kept.
      </p>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-3">
      <p className="max-w-measure">
        Azara doesn&apos;t have the ledger of this epoch{!isServed && ", because somebody else computed it"}. So it can&apos;t list the payouts, and your browser has
        nothing to compute them from.
      </p>
      {dataUri !== "" && (
        <p className="max-w-measure wrap-anywhere">
          The publisher says that the ledger is here: <ExternalLink href={dataUri}>{dataUri}</ExternalLink>
        </p>
      )}
      <p className="max-w-measure">
        If you have the file, you can{" "}
        <Link className="text-link" href={to(`${PAGES.verify}?epoch=${distributor}/${id}`)}>
          check it against the chain
        </Link>
        .
      </p>
    </div>
  );
}
