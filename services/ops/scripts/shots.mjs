// Opens pages in a real browser and takes their pictures, in four widths and both themes. It also
// reports what a picture can't show: sideways scrolling, errors in the console, failed requests
// and violations of the accessibility rules that axe can check.
//
//   node services/ops/scripts/shots.mjs <base URL> --out <folder> [options] <path>...
//
//   --widths 360,768,1280,1920   in px
//   --themes light,dark
//   --init <file>                a script that runs in every page before its own scripts
//   --cookie <name=value>        for example the preview cookie of the closed site, can be repeated
//   --click <selector>           pressed before the picture, for example "text=Connect wallet", can be repeated.
//                                The picture then shows the window instead of the whole page
//
// Writes <page>-<width>-<theme>.png, a long page in numbered parts, and report.json. Then it prints
// every finding once, with the views that have it. The exit code is 1 when there is any.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { AxeBuilder } from "@axe-core/playwright";
import { chromium } from "@playwright/test";

const PAGES_AT_ONCE = 4;
const HEIGHT = 900;
/** A taller picture gets shrunk by whatever shows it, until nobody can read it. */
const PART_HEIGHT = 2_400;
/** Some pages never fall silent, so this is how long to wait for it. */
const SETTLE_MS = 3_000;
/** What a page needs to draw the effect of a click. */
const DRAWING_MS = 250;
const RULES = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    widths: { type: "string", default: "360,768,1280,1920" },
    themes: { type: "string", default: "light,dark" },
    init: { type: "string" },
    cookie: { type: "string", multiple: true, default: [] },
    click: { type: "string", multiple: true, default: [] },
  },
});
const [baseUrl, ...paths] = positionals;
if (baseUrl === undefined || paths.length === 0 || values.out === undefined) {
  console.error("usage: shots.mjs <base URL> --out <folder> <path>...");
  process.exit(2);
}

function nameOf(path) {
  return path === "/" ? "home" : path.replace(/^\//, "").replaceAll(/[^a-zA-Z0-9]+/g, "-");
}

/** Runs in the page: the elements that make it wider than the window. */
function findOverflow() {
  const { clientWidth, scrollWidth } = document.documentElement;
  if (scrollWidth <= clientWidth) return [];
  return [...document.querySelectorAll("body *")]
    .filter((element) => element.getBoundingClientRect().right > clientWidth + 1)
    .slice(0, 5)
    .map((element) => `${element.tagName.toLowerCase()}.${String(element.getAttribute("class")).slice(0, 80)}`);
}

/** Without the origin and the key that Next adds when it loads a page in advance. */
function shortUrl(address) {
  const url = new URL(address);
  url.searchParams.delete("_rsc");
  return url.href.replace(new URL(baseUrl).origin, "");
}

async function settle(page) {
  await page.waitForLoadState("networkidle", { timeout: SETTLE_MS }).catch(() => null);
  await page.waitForTimeout(DRAWING_MS);
  await page.evaluate(() => document.fonts.ready.then(() => null));
}

async function takePictures(page, name, width) {
  if (values.click.length > 0) {
    await page.screenshot({ path: join(values.out, `${name}.png`) });
    return [`${name}.png`];
  }
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const pictures = [];
  for (let y = 0; y < height; y += PART_HEIGHT) {
    const picture = height <= PART_HEIGHT ? `${name}.png` : `${name}-${pictures.length + 1}.png`;
    const clip = { x: 0, y, width, height: Math.min(PART_HEIGHT, height - y) };
    await page.screenshot({ path: join(values.out, picture), fullPage: true, clip });
    pictures.push(picture);
  }
  return pictures;
}

async function shoot(browser, { path, width, theme }) {
  const context = await browser.newContext({
    baseURL: baseUrl, colorScheme: theme, reducedMotion: "reduce", viewport: { width, height: HEIGHT },
  });
  try {
    if (values.init !== undefined) await context.addInitScript({ path: values.init });
    await context.addCookies(
      values.cookie.map((cookie) => ({ name: cookie.split("=", 1)[0], value: cookie.slice(cookie.indexOf("=") + 1), url: baseUrl })),
    );
    // The message of the browser doesn't say which element broke the Content-Security-Policy.
    await context.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", ({ target, effectiveDirective, blockedURI }) => {
        console.error(`${effectiveDirective} blocks ${blockedURI} in ${target.outerHTML?.slice(0, 300) ?? "the page"}`);
      });
    });
    const page = await context.newPage();
    const consoleErrors = [];
    const failedRequests = [];
    page.on("console", (message) => {
      // Failed requests have a list of their own, with their addresses.
      if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => consoleErrors.push(String(error)));
    page.on("response", (response) => {
      if (response.status() >= 400) failedRequests.push(`${response.status()} ${shortUrl(response.url())}`);
    });
    page.on("requestfailed", (request) => {
      const reason = request.failure()?.errorText ?? "failed";
      // The browser drops what it no longer needs, for example after a redirect.
      if (reason !== "net::ERR_ABORTED") failedRequests.push(`${reason} ${shortUrl(request.url())}`);
    });

    const response = await page.goto(path, { waitUntil: "load" });
    await settle(page);
    for (const selector of values.click) {
      await page.locator(selector).first().click();
      await settle(page);
    }
    const view = `${nameOf(path)}-${width}-${theme}`;
    const pictures = await takePictures(page, view, width);
    const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze();
    return {
      view, path, pictures, status: response?.status() ?? null, overflow: await page.evaluate(findOverflow),
      consoleErrors, failedRequests,
      violations: violations.map(({ id, impact, help, nodes }) => ({
        id, impact, help, count: nodes.length, first: nodes[0]?.target.join(" "), html: nodes[0]?.html.slice(0, 200),
      })),
    };
  } finally {
    await context.close();
  }
}

/** A machine that runs out of memory may kill a tab. That says nothing about the page. */
async function shootOnceMore(browser, job) {
  return await shoot(browser, job).catch((error) => {
    if (!String(error).includes("Target crashed")) throw error;
    return shoot(browser, job);
  });
}

const findingsOf = ({ status, overflow, consoleErrors, failedRequests, violations }) => [
  ...(status === null || status >= 400 ? [`the page answered ${status}`] : []),
  ...(overflow.length > 0 ? [`scrolls sideways because of ${overflow.join(", ")}`] : []),
  ...consoleErrors.map((text) => `console: ${text}`),
  ...failedRequests.map((text) => `request: ${text}`),
  ...violations.map(({ id, impact, help, count, first }) => `axe ${id} (${impact}): ${help}, ${count} times, first ${first}`),
];

await mkdir(values.out, { recursive: true });
const jobs = paths.flatMap((path) =>
  values.themes.split(",").flatMap((theme) => values.widths.split(",").map((width) => ({ path, theme, width: Number(width) }))),
);
const report = [];
const browser = await chromium.launch();
try {
  await Promise.all(
    Array.from({ length: PAGES_AT_ONCE }, async () => {
      for (let job = jobs.shift(); job !== undefined; job = jobs.shift()) report.push(await shootOnceMore(browser, job));
    }),
  );
} finally {
  await browser.close();
}
report.sort((a, b) => (a.view < b.view ? -1 : 1));
await writeFile(join(values.out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

/** Names a page once if all of its views have the finding, and otherwise the views. */
function placesOf(entries) {
  return paths.flatMap((path) => {
    const views = entries.filter((entry) => entry.path === path).map(({ view }) => view);
    return views.length === report.filter((entry) => entry.path === path).length ? [nameOf(path)] : views;
  });
}

const found = new Map();
for (const entry of report) {
  for (const finding of new Set(findingsOf(entry))) found.set(finding, [...(found.get(finding) ?? []), entry]);
}
for (const [finding, entries] of found) console.log(`${finding}\n    ${placesOf(entries).join(" ")}`);
console.log(`${report.length} views, ${found.size} findings, pictures and report.json in ${values.out}`);
if (found.size > 0) process.exitCode = 1;
