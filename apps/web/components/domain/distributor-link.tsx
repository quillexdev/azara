import type { Address } from "@azara/protocol";
import type { Route } from "next";
import { Link } from "@/components/ui/link.tsx";
import { shortAddress } from "@/lib/address.ts";
import { cx } from "@/lib/classes.ts";

type Props = { address: Address; name: string | null; href: Route };

/** A distributor in a table. Anybody can use any name, so the address always stands next to it. */
export function DistributorLink({ address, name, href }: Props) {
  return (
    <Link className="group/name flex min-h-11 flex-col justify-center as-list:pb-1" href={href} prefetch={false}>
      {name !== null && <span className="font-medium group-hover/name:text-leaf group-hover/name:underline">{name}</span>}
      <span className={cx("font-mono whitespace-nowrap", name === null ? "group-hover/name:text-leaf group-hover/name:underline" : "text-13 text-muted")}>
        {shortAddress(address)}
      </span>
    </Link>
  );
}
