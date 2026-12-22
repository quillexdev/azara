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
//   --click <selector>           pressed before the picture, for example "text=Connect wallet", can be repeated
//
// Writes <page>-<width>-<theme>.png and report.json. The exit code is 1 when anything was found.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { AxeBuilder } from "@axe-core/playwright";
import { chromium } from "@playwright/test";

const PAGES_AT_ONCE = 4;
const HEIGHT = 900;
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

async function settle(page) {
  await page.waitForLoadState("networkidle", { timeout: SETTLE_MS }).catch(() => null);
  await page.waitForTimeout(DRAWING_MS);
  await page.evaluate(() => document.fonts.ready.then(() => null));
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
    const page = await context.newPage();
    const consoleErrors = [];
    const failedRequests = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", (error) => consoleErrors.push(String(error)));
    page.on("response", (response) => {
      if (response.status() >= 400) failedRequests.push(`${response.status()} ${response.url()}`);
    });
    page.on("requestfailed", (request) => {
      const reason = request.failure()?.errorText ?? "failed";
      // The browser drops what it no longer needs, for example after a redirect.
      if (reason !== "net::ERR_ABORTED") failedRequests.push(`${reason} ${request.url()}`);
    });

    const response = await page.goto(path, { waitUntil: "load" });
    await settle(page);
    for (const selector of values.click) {
      await page.locator(selector).first().click();
      await settle(page);
    }
    const picture = `${nameOf(path)}-${width}-${theme}.png`;
    await page.screenshot({ path: join(values.out, picture), fullPage: true });
    const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze();
    return {
      path, width, theme, picture, status: response?.status() ?? null, overflow: await page.evaluate(findOverflow),
      consoleErrors, failedRequests,
      violations: violations.map(({ id, impact, help, nodes }) => ({
        id, impact, help, count: nodes.length, first: nodes[0]?.target.join(" "), html: nodes[0]?.html.slice(0, 200),
      })),
    };
  } finally {
    await context.close();
  }
}

const findingsOf = ({ overflow, consoleErrors, failedRequests, violations }) =>
  overflow.length + consoleErrors.length + failedRequests.length + violations.length;

await mkdir(values.out, { recursive: true });
const jobs = paths.flatMap((path) =>
  values.themes.split(",").flatMap((theme) => values.widths.split(",").map((width) => ({ path, theme, width: Number(width) }))),
);
const report = [];
const browser = await chromium.launch();
try {
  await Promise.all(
    Array.from({ length: PAGES_AT_ONCE }, async () => {
      for (let job = jobs.shift(); job !== undefined; job = jobs.shift()) report.push(await shoot(browser, job));
    }),
  );
} finally {
  await browser.close();
}
report.sort((a, b) => (a.picture < b.picture ? -1 : 1));
await writeFile(join(values.out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

const withFindings = report.filter((entry) => findingsOf(entry) > 0);
for (const { picture, overflow, consoleErrors, failedRequests, violations } of withFindings) {
  console.log(JSON.stringify({ picture, overflow, consoleErrors, failedRequests, violations }));
}
console.log(JSON.stringify({ pictures: report.length, withFindings: withFindings.length, folder: values.out }));
if (withFindings.length > 0) process.exitCode = 1;
