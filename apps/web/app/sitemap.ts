import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { guidePage } from "@/components/content/guides.ts";
import { DOC_PAGES } from "@/content/docs/index.ts";
import { api } from "@/lib/api.ts";
import { settings } from "@/lib/config.ts";
import { opensWhileClosed } from "@/lib/gate.ts";
import { distributorPage, PAGES } from "@/lib/pages.ts";
import { getSite } from "@/lib/site.ts";

const DIRECTORY_SECONDS = 3_600;
const PAGE_SIZE = 100;
const MOST_PAGES = 20;

const LISTED = [
  PAGES.home, PAGES.explore, PAGES.claim, PAGES.create, PAGES.verify, PAGES.status, ...DOC_PAGES.map(guidePage),
  PAGES.security, PAGES.terms, PAGES.privacy,
];

/** The pages with a text, and every distributor that Explore shows. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // While the site is built, nobody knows yet whether it will be open.
  await connection();
  const { config } = await getSite();
  // Before its opening, production leads every other address to the home page.
  const isOpen = config?.siteOpen ?? settings.env !== "production";
  const pages = isOpen ? [...LISTED, ...(await listDistributors())] : LISTED.filter((path) => path === PAGES.home || opensWhileClosed(path));
  return pages.map((path) => ({ url: `${settings.siteUrl}${path === "/" ? "" : path}` }));
}

/** As many as the API gives. A list that ends early is better than none. */
async function listDistributors(): Promise<string[]> {
  const found: string[] = [];
  let cursor: string | undefined;
  try {
    for (let page = 0; page < MOST_PAGES; page++) {
      const { items, nextCursor } = await api.distributors({ cursor, limit: PAGE_SIZE }, { revalidate: DIRECTORY_SECONDS });
      found.push(...items.map(({ address }) => distributorPage(address)));
      if (nextCursor === null) break;
      cursor = nextCursor;
    }
  } catch (error) {
    console.error(`the sitemap ends after ${found.length} distributors:`, error);
  }
  return found;
}
