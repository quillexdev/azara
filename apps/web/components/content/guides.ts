// Which guide belongs to which address. See content/README.md.
import type { Route } from "next";
import { DOC_PAGES } from "@/content/docs/index.ts";
import type { DocPage } from "@/content/docs/index.ts";
import { PAGES, to } from "@/lib/pages.ts";

const [FIRST] = DOC_PAGES;

/** The first guide is `/docs` itself. */
export function guidePage({ slug }: DocPage): Route {
  return slug === FIRST.slug ? PAGES.docs : to(`/docs/${slug}`);
}

/** Takes the parts of the address after `/docs`. */
export function findGuide([slug = FIRST.slug, ...rest]: readonly string[]): DocPage | undefined {
  return rest.length === 0 ? DOC_PAGES.find((guide) => guide.slug === slug) : undefined;
}
