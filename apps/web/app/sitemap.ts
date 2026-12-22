import type { DistributorSummary } from "@azara/protocol/api";
import type { MetadataRoute } from "next";
import { DOC_PAGES } from "@/content/docs/index.ts";
import { api } from "@/lib/api.ts";
import { settings } from "@/lib/config.ts";
import { opensWhileClosed } from "@/lib/gate.ts";
import { distributorPage, PAGES } from "@/lib/pages.ts";

export const revalidate = 3600;

const LISTED = [
  PAGES.home, PAGES.explore, PAGES.claim, PAGES.create, PAGES.verify, PAGES.status, PAGES.docs,
  ...DOC_PAGES.slice(1).map(({ slug }) => `/docs/${slug}`),
  PAGES.security, PAGES.terms, PAGES.privacy,
];
const PAGE_SIZE = 100;
const MOST_PAGES = 20;

/** The pages with a text, and every distributor that Explore shows. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  try {
    const { siteOpen } = await api.config({ revalidate });
    if (!siteOpen) return LISTED.filter((path) => path === PAGES.home || opensWhileClosed(path)).map(entryOf);
    return [...LISTED, ...(await allDistributors()).map(({ address }) => distributorPage(address))].map(entryOf);
  } catch (error) {
    console.error("the sitemap has no distributors, because the API didn't answer:", error);
    return LISTED.map(entryOf);
  }
}

function entryOf(path: string): MetadataRoute.Sitemap[number] {
  return { url: `${settings.siteUrl}${path === "/" ? "" : path}` };
}

async function allDistributors(): Promise<DistributorSummary[]> {
  const found: DistributorSummary[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MOST_PAGES; page++) {
    const { items, nextCursor } = await api.distributors({ cursor, limit: PAGE_SIZE }, { revalidate });
    found.push(...items);
    if (nextCursor === null) break;
    cursor = nextCursor;
  }
  return found;
}
