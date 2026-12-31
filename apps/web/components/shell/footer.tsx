import type { Address } from "@azara/protocol";
import type { Route } from "next";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { Link } from "@/components/ui/link.tsx";
import { cx } from "@/lib/classes.ts";
import { settings } from "@/lib/config.ts";
import { PAGES } from "@/lib/pages.ts";
import type { Theme } from "@/lib/theme.ts";
import { ThemeChoice } from "./theme-choice.tsx";

type Page = { href: Route; label: string };

const OPEN: readonly Page[] = [
  { href: PAGES.security, label: "Security" },
  { href: PAGES.status, label: "Status" },
  { href: PAGES.verify, label: "Verify" },
  { href: PAGES.api, label: "API" },
];
/** Until the site opens, the other pages lead nowhere. */
const CLOSED: readonly Page[] = [
  { href: PAGES.security, label: "Security" },
  { href: PAGES.api, label: "API" },
];
const LEGAL: readonly Page[] = [
  { href: PAGES.terms, label: "Terms" },
  { href: PAGES.privacy, label: "Privacy" },
];

type Props = {
  isClosed: boolean;
  /** Null while there is no factory on this network. */
  factory: Address | null;
  theme: Theme | null;
};

export function Footer({ isClosed, factory, theme }: Props) {
  return (
    <footer className="mt-28 border-t border-line">
      <div className="page-width flex flex-wrap justify-between gap-x-12 gap-y-6 py-12">
        {/* From 640 to 1023 px there is room for two of the three. With the links on a line of their own, none is left over. */}
        <nav aria-label="More" className={cx("-mt-2.5 max-w-full", factory !== null && "sm:max-lg:w-full")}>
          <ul className="flex flex-wrap gap-x-6 text-15">
            <FooterLinks pages={isClosed ? CLOSED : OPEN} />
            <li>
              <ExternalLink className="flex min-h-11 items-center" href={settings.repoUrl}>
                GitHub
              </ExternalLink>
            </li>
            <FooterLinks pages={LEGAL} />
          </ul>
        </nav>
        {factory !== null && (
          <div>
            <p className="text-15 text-muted">Factory contract</p>
            <AddressChip address={factory} label="Factory address" />
          </div>
        )}
        <ThemeChoice initial={theme} />
      </div>
    </footer>
  );
}

function FooterLinks({ pages }: { pages: readonly Page[] }) {
  return pages.map(({ href, label }) => (
    <li key={href}>
      <Link className="text-link -mx-3 flex min-h-11 items-center px-3" href={href}>
        {label}
      </Link>
    </li>
  ));
}
