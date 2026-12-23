import type { EpochResponse } from "@azara/protocol/api";
import Link from "next/link";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { settings } from "@/lib/config.ts";
import { PAGES, to } from "@/lib/pages.ts";

/** Why an epoch can't be recomputed with a ledger from Azara, and what somebody can do about it. `isServed` is null when nobody knows. */
export function NoLedger({ epoch: { distributor, id, status, cancelledBy, dataUri }, isServed }: { epoch: EpochResponse; isServed: boolean | null }) {
  const isOurs = dataUri.startsWith(`${settings.apiUrl}/`);
  // Azara deletes them, apart from those that its attester has refused. The operators can have changed since.
  const isReplaced = status === "cancelled" && cancelledBy !== "attester" && (isServed === true || isOurs);
  return (
    <div className="grid grid-cols-1 gap-3">
      <p className="max-w-measure">
        Azara doesn&apos;t have the ledger of this epoch{isServed === false && !isOurs && ", because somebody else computed it"}. So it can&apos;t list the
        payouts, and your browser has nothing to compute them from.
      </p>
      {isReplaced && (
        <p className="max-w-measure">When the period of a cancelled epoch is proposed again, Azara keeps only the ledger of the newer epoch.</p>
      )}
      {dataUri !== "" && !isReplaced && (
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
