import type { Metadata } from "next";
import { Directory, searchDirectory } from "@/components/distributor/directory.tsx";
import { directoryAnswer } from "@/components/distributor/directory-answer.ts";
import { DirectoryFilters } from "@/components/distributor/directory-filters.tsx";
import { readDirectoryQuery } from "@/components/distributor/directory-query.ts";
import type { SearchParams } from "@/lib/page-data.ts";
import { PAGES } from "@/lib/pages.ts";
import { getSite } from "@/lib/site.ts";

export const metadata: Metadata = {
  title: "Explore",
  description: "The distributors on Azara: which asset each one pays out, who receives it, how much has been claimed, and when the running period ends.",
  alternates: { canonical: PAGES.explore },
};

/** Nothing here waits in a Suspense: only a script could put it into its place, and the search has to work without one. */
export default async function ExplorePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const query = readDirectoryQuery(await searchParams);
  const [{ config }, found] = await Promise.all([getSite(), searchDirectory(query)]);
  const assets = config?.assets ?? [];
  return (
    <div className="page-width grid grid-cols-1 gap-8 pt-12 pb-18">
      <div className="grid gap-3">
        <h1 className="text-38">Explore</h1>
        <p className="max-w-measure text-muted">
          Anyone can create a distributor and give it any name. Compare the address with one that the project itself has
          published.
        </p>
      </div>
      <DirectoryFilters answer={directoryAnswer(query, found, assets)} assets={assets} query={query} />
      <Directory assets={assets} found={found} query={query} />
    </div>
  );
}
