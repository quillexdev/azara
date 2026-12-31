import type { Address } from "@azara/protocol";
import type { Route } from "next";
import { Link } from "@/components/ui/link.tsx";
import { shortAddress } from "@/lib/address.ts";
import { cx } from "@/lib/classes.ts";

type Props = { address: Address; name: string | null; href: Route };

/** The mouse can be over the address as well. */
const LOOK = "text-link group-hover/name:decoration-2";

/** A distributor in a table. Anybody can use any name, so the address always stands next to it. */
export function DistributorLink({ address, name, href }: Props) {
  return (
    <Link className="group/name flex min-h-11 flex-col justify-center as-list:pb-1" href={href} prefetch={false}>
      {name !== null && <span className={cx(LOOK, "font-medium")}>{name}</span>}
      <span className={cx("font-mono whitespace-nowrap", name === null ? LOOK : "text-13 text-muted")}>
        {shortAddress(address)}
      </span>
    </Link>
  );
}
