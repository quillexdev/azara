import type { Address } from "@azara/protocol";
import type { DistributorResponse } from "@azara/protocol/api";
import type { ReactNode } from "react";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { Link } from "@/components/ui/link.tsx";
import { explorer, settings } from "@/lib/config.ts";
import { dayText, durationText } from "@/lib/format.ts";
import { to } from "@/lib/pages.ts";
import type { Served } from "./next-epoch.ts";

/** Everybody with a say in a distributor, and the times that nobody can change. */
export function Control({ distributor, served }: { distributor: DistributorResponse; served: Served }) {
  const { address, owner, operators, roleDelay, reviewPeriod, claimWindow, sourceVerified, createdAt } = distributor;
  const url = explorer.address(address);
  return (
    <section aria-labelledby="control" className="grid grid-cols-1 gap-x-12 gap-y-6 lg:grid-cols-[1fr_2fr]">
      <h2 className="text-28" id="control">
        Who controls this
      </h2>
      <div className="grid grid-cols-1 gap-6">
        <dl className="border-t border-line">
          <Role address={owner} name="Issuer">
            Can stop an epoch until claims open, and schedule new rules or new operators. Can&apos;t withdraw the payout asset.
          </Role>
          <Role address={operators.publisher} name="Publisher">
            Computes each epoch and proposes it. {served.publisher ? "Run by Azara." : "Not run by Azara."}
          </Role>
          <Role address={operators.attester} name="Attester">
            Computes each epoch again and confirms it, or stops it. {served.attester ? "Run by Azara." : "Not run by Azara."}
          </Role>
          <Time name="Delay" value={durationText(roleDelay)}>
            New rules and new operators are announced at least this long before they count.
          </Time>
          <Time name="Review period" value={durationText(reviewPeriod)}>
            The time between the confirmation of an epoch and the first claim.
          </Time>
          <Time name="Claim window" value={durationText(claimWindow)}>
            What nobody has claimed by then goes into a later epoch.
          </Time>
        </dl>
        <p className="max-w-measure text-15 text-muted">
          The delay, the review period and the claim window can never change. Azara&apos;s factory created this contract on{" "}
          <span className="whitespace-nowrap">{dayText(createdAt)}</span>.{" "}
          {url !== null && sourceVerified && <ExternalLink href={`${url}?tab=contract`}>Verified source</ExternalLink>}
          {!sourceVerified && (
            <>
              Its source code is <ExternalLink href={`${settings.repoUrl}/blob/main/contracts/src/AzaraDistributor.sol`}>in the repository</ExternalLink>.
            </>
          )}
        </p>
        <p>
          <Link className="text-link -my-3 inline-block py-3" href={to("/docs/roles-and-limits")}>
            What each role can do
          </Link>
        </p>
      </div>
    </section>
  );
}

const ROW = "grid grid-cols-1 gap-x-6 border-b border-line py-3 sm:grid-cols-[8rem_minmax(0,1fr)]";

function Role({ name, address, children }: { name: string; address: Address; children: ReactNode }) {
  return (
    <div className={ROW}>
      <dt className="font-medium sm:flex sm:h-11 sm:items-center">{name}</dt>
      <dd>
        <AddressChip address={address} label={name} />
        <p className="max-w-measure text-15 text-muted">{children}</p>
      </dd>
    </div>
  );
}

function Time({ name, value, children }: { name: string; value: string; children: string }) {
  return (
    <div className={ROW}>
      <dt className="font-medium">{name}</dt>
      <dd>
        {value}
        <p className="max-w-measure text-15 text-muted">{children}</p>
      </dd>
    </div>
  );
}
