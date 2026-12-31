import type { Address } from "@azara/protocol";
import type { Asset, DistributorResponse } from "@azara/protocol/api";
import { Notice } from "@/components/domain/notice.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { Link } from "@/components/ui/link.tsx";
import { managePage, to } from "@/lib/pages.ts";
import type { Served } from "./next-epoch.ts";

type Props = {
  distributor: DistributorResponse;
  served: Served;
  /** Which of the operators that take over later are Azara's. Null when there are none, and when nobody knows. */
  servedLater: Served | null;
  /** The assets that Azara has checked. Null while the API doesn't say which. */
  assets: readonly Asset[] | null;
};

/** Says what Azara does not do for this distributor. Nothing appears when it does everything. */
export function Strangers({ distributor: { address: distributor, asset, operators }, served, servedLater, assets }: Props) {
  const isUnchecked = assets !== null && assets.every(({ address }) => address !== asset.address);
  return (
    <>
      {operators.retired ? (
        <RetiredOperators distributor={distributor} isSolved={servedLater !== null && servedLater.publisher && servedLater.attester} />
      ) : (
        !(served.publisher && served.attester) && <OtherOperators served={served} />
      )}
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

/** Azara can't change them itself. Only the issuer can, and `isSolved` says that it already has. */
function RetiredOperators({ distributor, isSolved }: { distributor: Address; isSolved: boolean }) {
  return (
    <Notice title="Azara has replaced its operators">
      <p className="max-w-measure">
        This distributor still names an old one, so it gets no new epochs{isSolved ? " until the change takes effect" : ". Its issuer can schedule the new operators"}.
        Epochs that are already open aren&apos;t affected.
      </p>
      {!isSolved && (
        <p>
          <Link className="text-link -my-3 inline-block py-3" href={managePage(distributor)}>
            Change the operators
          </Link>
        </p>
      )}
    </Notice>
  );
}

function OtherOperators({ served }: { served: Served }) {
  return (
    <Notice title={served.publisher ? "Uses a custom attester" : "Uses a custom publisher"}>
      <p className="max-w-measure">{operatorsText(served)}</p>
      <p>
        <Link className="text-link -my-3 inline-block py-3" href={to("/docs/roles-and-limits#publisher-and-attester")}>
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
