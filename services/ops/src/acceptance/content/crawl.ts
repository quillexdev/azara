// Follows every link of the website from page to page, and keeps what a visitor gets to read and
// what the browser gets to load.
import type { BrowserContext } from "@playwright/test";
import { z } from "zod";
import { must, present } from "../check.ts";
import { kindOf } from "./rules.ts";

/** docs/08 section 2. The test networks have `/launch` as well. */
export const PAGES = ["/", "/explore", "/claim", "/create", "/manage", "/verify", "/docs", "/security", "/status", "/terms", "/privacy"];

const PAGES_AT_ONCE = 4;
/** So many pages of the same kind stand for all of them. */
const PER_KIND = 3;
/** Some pages never fall silent, so this is how long to wait for it. */
const SETTLE_MS = 10_000;
const LOAD_WITHIN_MS = 60_000;
/** How a script names another one that the browser only loads once somebody needs it. On Vercel, they are in a folder of their own. */
const LATER_SCRIPTS = /static\/(?:immutable\/)?chunks\/[\w.~-]+\.js/g;

export type SitePage = {
  path: string;
  status: number;
  html: string;
  language: string;
  headings: number;
  /** Every piece of text on its own, also those that only a screen reader finds. */
  texts: string[];
  /** Whole addresses. */
  links: string[];
  /** Files and answers of this site that the page wanted and did not get. */
  missing: string[];
};

/** The scripts by their path, also those that no page has loaded yet. */
export type Crawl = { pages: SitePage[]; scripts: Map<string, string> };

/** What is wrong with these pages, apart from what they say. */
export const findBroken = (pages: readonly SitePage[]): string[] => pages.flatMap(({ path, status, language, headings, missing }) => {
  if (status !== 200) return [`${path} answers with ${status}`];
  if (language !== "en") return [`${path} says that its language is "${language}"`];
  if (headings !== 1) return [`${path} has ${headings} main headings`];
  return missing.map((what) => `${path} did not get ${what}`);
});

/** Runs in the page. */
const READ_PAGE = `(() => {
  const texts = [];
  const note = (text) => {
    const trimmed = (text ?? "").replace(/\\s+/g, " ").trim();
    if (trimmed !== "") texts.push(trimmed);
  };
  note(document.title);
  note(document.querySelector('meta[name="description"]')?.content);
  for (const name of ["aria-label", "alt", "title", "placeholder"]) {
    for (const element of document.querySelectorAll("[" + name + "]")) note(element.getAttribute(name));
  }
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    if (walker.currentNode.parentElement.closest("script, style, noscript, template") === null) note(walker.currentNode.data);
  }
  return {
    language: document.documentElement.lang,
    headings: document.querySelectorAll("h1").length,
    texts,
    links: [...document.querySelectorAll("a[href]")].map(({ href }) => href),
  };
})()`;
const pageContent = z.object({ language: z.string(), headings: z.number(), texts: z.array(z.string()), links: z.array(z.string()) });

/** Starts with these paths. Links with a query only count without it. */
export async function crawl(context: BrowserContext, siteUrl: string, paths: readonly string[], signal: AbortSignal): Promise<Crawl> {
  const { origin } = new URL(siteUrl);
  const queue = [...paths];
  const visited = new Set(paths.map((path) => path.split("?")[0]));
  const kinds = new Map<string, number>();
  const pages: SitePage[] = [];
  const files = new Map<string, string>();

  const visit = async (path: string): Promise<void> => {
    const page = await context.newPage();
    const missing: string[] = [];
    page.on("response", (response) => {
      const url = new URL(response.url());
      const type = response.request().resourceType();
      if (url.origin !== origin || type === "document") return;
      if (response.status() >= 400) missing.push(`${url.pathname}: ${response.status()}`);
      else if (type === "script") files.set(url.pathname, url.href);
    });
    try {
      const response = present(await page.goto(path, { timeout: LOAD_WITHIN_MS }), `${path} did not load`);
      const html = await response.text();
      await page.waitForLoadState("networkidle", { timeout: SETTLE_MS }).catch(() => undefined);
      const content = pageContent.parse(await page.evaluate(READ_PAGE));
      pages.push({ path, status: response.status(), html, missing, ...content });
      for (const link of content.links.filter((href) => URL.canParse(href)).map((href) => new URL(href))) {
        const kind = kindOf(link.pathname);
        if (link.origin !== origin || visited.has(link.pathname) || (kinds.get(kind) ?? 0) >= PER_KIND) continue;
        kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
        visited.add(link.pathname);
        queue.push(link.pathname);
      }
    } finally {
      await page.close();
    }
  };
  while (queue.length > 0) {
    signal.throwIfAborted();
    await Promise.all(queue.splice(0, PAGES_AT_ONCE).map(visit));
  }

  const scripts = new Map<string, string>();
  for (const [path, url] of files) {
    const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(LOAD_WITHIN_MS)]) });
    must(response.ok, `the script ${path} answered with ${response.status}`);
    const text = await response.text();
    scripts.set(path, text);
    for (const name of text.match(LATER_SCRIPTS) ?? []) {
      const later = `/_next/${name}`;
      if (!files.has(later)) files.set(later, `${origin}${later}`); // it gets its turn in this same loop
    }
  }
  return { pages: pages.sort((a, b) => (a.path < b.path ? -1 : 1)), scripts };
}
