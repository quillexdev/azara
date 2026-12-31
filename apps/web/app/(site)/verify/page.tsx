import type { Metadata } from "next";
import Link from "next/link";
import { Verifier } from "@/components/recompute/verifier.tsx";
import { firstOf } from "@/lib/page-data.ts";
import type { SearchParams } from "@/lib/page-data.ts";
import { PAGES, to } from "@/lib/pages.ts";

export const metadata: Metadata = {
  title: "Verify",
  description: "Recompute any epoch in your own browser, from its ledger to its root, and compare the result with what is stored on chain.",
  alternates: { canonical: PAGES.verify },
};

export default async function VerifyPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { epoch } = await searchParams;
  return (
    <div className="page-width grid grid-cols-1 gap-12 pt-12 pb-18">
      <div className="grid gap-3">
        <h1 className="text-38">Verify</h1>
        <p className="max-w-measure text-muted">
          Every epoch comes from a ledger, a file that lists all balances and transfers that count. From this file, your browser
          can compute every payout again and compare the result with the chain.
        </p>
      </div>
      <Verifier asked={firstOf(epoch) ?? ""} />
      <section className="grid grid-cols-1 gap-x-12 gap-y-8 border-t border-line pt-12 md:grid-cols-2">
        <div className="grid content-start gap-3">
          <h2 className="text-21">What a match shows</h2>
          <p className="max-w-measure">
            The ledger is the file whose hash is stored on chain, and the root follows from it by the published formula.
          </p>
          <p>
            <Link className="text-link -my-3 inline-block py-3" href={to("/docs/how-shares-are-calculated")}>
              How shares are calculated
            </Link>
          </p>
        </div>
        <div className="grid content-start gap-3">
          <h2 className="text-21">What it doesn&apos;t show</h2>
          <p className="max-w-measure">
            Whether the ledger is complete. Azara&apos;s attester checks that before it confirms an epoch, by building its own ledger
            from its own data source.
          </p>
          <p>
            <Link
              className="text-link -my-3 inline-block py-3"
              href={to("/docs/recompute-from-the-command-line#what-a-match-tells-you-and-what-it-doesnt")}
            >
              How to check the lines about your address
            </Link>
          </p>
        </div>
      </section>
    </div>
  );
}
