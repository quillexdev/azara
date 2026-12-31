import type { Metadata } from "next";
import { HowItWorks } from "@/components/branch/how-it-works.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { Link } from "@/components/ui/link.tsx";
import { settings } from "@/lib/config.ts";
import { PAGES } from "@/lib/pages.ts";

export const metadata: Metadata = { alternates: { canonical: "/" } };

/** What production shows at `/` until it opens. The proxy decides when, see proxy.ts. */
export default function OpeningPage() {
  return (
    <div className="page-width grid items-center gap-12 py-12 lg:grid-cols-[3fr_4fr] lg:py-18">
      <div className="grid gap-6 lg:order-last lg:pl-12">
        <h1 className="text-38 sm:text-56">Azara opens soon.</h1>
        <p className="max-w-measure text-21 text-muted">Revenue payouts anyone can recompute, on Robinhood Chain.</p>
        <ul className="mt-2 border-t border-line text-21 font-medium [&_a]:flex [&_a]:min-h-16 [&_a]:items-center [&_li]:border-b [&_li]:border-line">
          <li>
            <Link className="hover:text-leaf" href={PAGES.docs}>
              Docs
            </Link>
          </li>
          <li>
            <Link className="hover:text-leaf" href={PAGES.security}>
              Security
            </Link>
          </li>
          <li>
            <ExternalLink className="text-ink no-underline hover:text-leaf" href={settings.repoUrl}>
              GitHub
            </ExternalLink>
          </li>
        </ul>
      </div>
      <HowItWorks />
    </div>
  );
}
