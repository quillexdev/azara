import { chromium } from "@playwright/test";
import type { Browser } from "@playwright/test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startServer } from "../../testing/server.ts";
import type { TestServer } from "../../testing/server.ts";
import { crawl, findBroken } from "./crawl.ts";

const address = (digit: number) => `0x${String(digit).repeat(40)}`;
const page = (body: string, change: { lang?: string; head?: string } = {}) =>
  `<!doctype html><html lang="${change.lang ?? "en"}"><head><title>A page</title>${change.head ?? ""}</head><body>${body}</body></html>`;

/** What the pages of this site hold. Everything else is missing. */
const PAGES: Record<string, string> = {
  "/": page(`<h1>Home</h1><a href="/about?from=home#top">About</a> <a href="/late">Late</a> <a href="mailto:x@example.org">Mail</a>
    <a href="https://example.org/elsewhere">Elsewhere</a> ${[1, 2, 3, 4, 5].map((digit) => `<a href="/d/${address(digit)}">${digit}</a>`).join(" ")}`),
  "/about": page('<h1>About</h1><img alt="A  tree" src="data:,"><button aria-label="Close it">x</button><script>const inline = "code";</script><a href="/gone">Gone</a>', {
    head: '<meta name="description" content="What it is">',
  }),
  "/late": page('<h1>Late</h1><p id="p"></p><script src="/late.js"></script><img alt="" src="/lost.png">'),
  "/two": page("<h1>One</h1><h1>Two</h1>", { lang: "id" }),
  ...Object.fromEntries([1, 2, 3, 4, 5].map((digit) => [`/d/${address(digit)}`, page("<h1>Distributor</h1>")])),
};
const SCRIPT = 'document.getElementById("p").textContent = "Written later"; const kept = ["static/chunks/0a-click.js"];';
/** What the browser would load after a click. They name each other. */
const LATER: Record<string, string> = {
  "/_next/static/chunks/0a-click.js": 'load("static/immutable/chunks/1b_worker.js")',
  "/_next/static/immutable/chunks/1b_worker.js": 'load("static/chunks/0a-click.js")',
};

let server: TestServer;
let browser: Browser;
const asked: string[] = [];

beforeAll(async () => {
  browser = await chromium.launch();
  server = await startServer(({ url = "" }) => {
    asked.push(url);
    const script = url === "/late.js" ? SCRIPT : LATER[url];
    if (script !== undefined) return { body: script };
    const found = PAGES[url.split("?")[0] ?? ""];
    return found === undefined ? { status: 404, body: page("<h1>Not found</h1>") } : { body: found };
  });
});
afterAll(async () => {
  await browser.close();
  server.stop();
});

it("follows every link of the site, and reads what a visitor can read", async () => {
  const context = await browser.newContext({ baseURL: server.url });
  const { pages, scripts } = await crawl(context, server.url, ["/", "/two"], new AbortController().signal);
  // Three distributors stand for all five. Nothing is asked twice, and other sites stay alone.
  expect(pages.map(({ path }) => path)).toEqual(["/", "/about", ...[1, 2, 3].map((digit) => `/d/${address(digit)}`), "/gone", "/late", "/two"]);
  const askedPages = asked.filter((url) => !/\.\w+$/.test(url));
  expect(new Set(askedPages).size).toBe(askedPages.length);
  expect([...scripts]).toEqual([["/late.js", SCRIPT], ...Object.entries(LATER)]);

  const texts = Object.fromEntries(pages.map((found) => [found.path, found.texts]));
  expect(texts["/about"]).toEqual(["A page", "What it is", "Close it", "A tree", "About", "x", "Gone"]);
  expect(texts["/late"]).toContain("Written later");
  expect(pages[0]?.links).toContain("https://example.org/elsewhere");
  expect(findBroken(pages)).toEqual(["/gone answers with 404", "/late did not get /lost.png: 404", '/two says that its language is "id"']);
  await context.close();
});

it("stops between two pages when it is told to", async () => {
  const context = await browser.newContext({ baseURL: server.url });
  await expect(crawl(context, server.url, ["/"], AbortSignal.abort(new Error("received SIGTERM")))).rejects.toThrow("received SIGTERM");
  await context.close();
});
