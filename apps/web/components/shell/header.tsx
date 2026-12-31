import { Link } from "@/components/ui/link.tsx";
import { Logo } from "@/components/ui/logo.tsx";
import { cx } from "@/lib/classes.ts";
import { PAGES } from "@/lib/pages.ts";
import { NavLink } from "./nav-link.tsx";
import { WalletButton } from "./wallet-button.tsx";

const OPEN = [
  { href: PAGES.explore, label: "Explore" },
  { href: PAGES.claim, label: "Claim" },
  { href: PAGES.create, label: "Create" },
  { href: PAGES.docs, label: "Docs" },
];
/** Until the site opens, only these lead anywhere. */
const CLOSED = [
  { href: PAGES.docs, label: "Docs" },
  { href: PAGES.security, label: "Security" },
];

/** On a phone the links get their own line, so nothing hides behind a menu. The smallest tablets have just enough room for one line. */
export function Header({ isClosed }: { isClosed: boolean }) {
  return (
    <header className="border-b border-line">
      <div className="page-width flex flex-wrap items-center justify-between gap-x-12 sm:flex-nowrap sm:max-md:gap-x-5">
        <Link aria-label="Azara, home" className="flex h-18 items-center rounded-control" href={PAGES.home}>
          <Logo />
        </Link>
        <nav aria-label="Main" className="max-sm:order-last max-sm:w-full sm:flex-1">
          <ul className={cx("flex gap-8 sm:max-md:gap-5", !isClosed && "max-sm:justify-between max-sm:gap-4")}>
            {(isClosed ? CLOSED : OPEN).map(({ href, label }) => (
              <li key={label}>
                <NavLink href={href}>{label}</NavLink>
              </li>
            ))}
          </ul>
        </nav>
        {!isClosed && <WalletButton />}
      </div>
    </header>
  );
}
