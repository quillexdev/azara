import type { Asset, DistributorResponse } from "@azara/protocol/api";
import Link from "next/link";
import { Notice } from "@/components/domain/notice.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { to } from "@/lib/pages.ts";
import type { Served } from "./next-epoch.ts";

type Props = {
  distributor: DistributorResponse;
  served: Served;
  /** The assets that Azara has checked. Null while the API doesn't say which. */
  assets: readonly Asset[] | null;
};

/** Says what Azara does not do for this distributor. Nothing appears when it does everything. */
export function Strangers({ distributor: { asset }, served, assets }: Props) {
  const isUnchecked = assets !== null && assets.every(({ address }) => address !== asset.address);
  return (
    <>
      {!(served.publisher && served.attester) && <OtherOperators served={served} />}
      {isUnchecked && (
        <Notice title="Azara hasn't checked the token that this distributor pays out.">
          <p className="max-w-measure wrap-anywhere">
            Its contract calls itself {asset.symbol}. Anyone can make a token with a well-known symbol, so compare the address.
            {served.publisher && " Azara proposes no epochs for assets that it hasn't checked."}
          </p>
          <AddressChip address={asset.address} label="Token" />
        </Notice>
      )}
    </>
  );
}

function OtherOperators({ served }: { served: Served }) {
  return (
    <Notice title={served.publisher ? "Uses a custom attester" : "Uses a custom publisher"}>
      <p className="max-w-measure">{operatorsText(served)}</p>
      <p>
        <Link className="text-link" href={to("/docs/roles-and-limits#publisher-and-attester")}>
          What a publisher and an attester do
        </Link>
      </p>
    </Notice>
  );
}

function operatorsText({ publisher, attester }: Served): string {
  if (publisher) return "Azara proposes the epochs of this distributor, but somebody else confirms them.";
  if (attester) return "Somebody else computes and proposes the epochs of this distributor. Azara only confirms them.";
  return "Somebody else computes the epochs of this distributor and confirms them. Azara does neither, and it can't tell who is behind the two addresses. If one person controls both, that person alone decides who gets the funds that no epoch has reserved yet.";
}
