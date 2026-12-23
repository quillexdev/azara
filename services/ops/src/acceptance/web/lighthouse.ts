// W18: how fast and how sound the public pages are on a phone, as Lighthouse sees it, against the
// targets of docs/08 section 15.
import { gzipSync } from "node:zlib";
import { freePort } from "@azara/chain/testing/ports";
import { chromium } from "@playwright/test";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { must, mustEqual, present } from "../check.ts";
import type { Notes } from "../runner.ts";
import { expect } from "./pages.ts";
import type { Web } from "./shared.ts";

/** Points out of 100. */
const TARGETS = { performance: 90, accessibility: 100, "best-practices": 95, seo: 95 } as const;
type Category = keyof typeof TARGETS;
const CATEGORIES = Object.keys(TARGETS) as Category[];
const LARGEST_PAINT_MS = 2_500;
const LAYOUT_SHIFT = 0.1;
const INTERACTION_MS = 200;
/** All scripts that a page names in its HTML, packed with gzip. */
const SCRIPT_BYTES = 180_000;
/** Not a public page to read, but a form for issuers that ends in a transaction. It checks every entry in the browser and may bring more. */
const HEAVIER = ["/create"];
/** Other programs on this machine can make a page look slower than it is, and never faster. So a slow one is tried again for this long, and the fastest try counts. */
const TRYING_MS = 120_000;
/** The test networks ask search engines to stay away, and Lighthouse would count that as a mistake. */
const SKIPPED = ["is-crawlable"];
const PHONE = { viewport: { width: 412, height: 823 }, isMobile: true, hasTouch: true };
/** How much slower a phone is, the same as in Lighthouse. */
const SLOWDOWN = 4;

export type Measured = {
  scores: Record<Category, number>;
  largestPaint: number;
  layoutShift: number;
  /** The audits that cost points, apart from those about speed. */
  problems: string[];
};

/** W18 */
export async function beFast(world: Web, { evidence }: Notes): Promise<void> {
  const { url, log, signal } = world;
  const { distributor, id, account } = await world.sample();
  const paths = [
    "/", "/explore", `/d/${distributor}`, `/d/${distributor}/epochs/${id}`, `/claim?address=${account}`, "/create", "/verify", "/status",
    "/docs", "/docs/how-shares-are-calculated", "/security", "/terms",
  ];
  const port = await freePort();
  const browser = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
  const close = () => void browser.close();
  signal.addEventListener("abort", close, { once: true });
  const misses: string[] = [];
  const pages: Record<string, unknown> = {};
  try {
    for (const path of paths) {
      signal.throwIfAborted();
      const bytes = await weighScripts(`${url}${path}`, signal);
      if (bytes > SCRIPT_BYTES && !HEAVIER.includes(path)) misses.push(`${path} starts with ${bytes} bytes of scripts`);
      const runs = await tryUntil((tries) => isFast(summarize(tries)), async () => await measure(`${url}${path}`, port));
      const { problems, ...result } = summarize(runs);
      misses.push(...missesOf({ problems, ...result }).map((miss) => `${path}: ${miss}`));
      // Points that go up and down speak of a busy machine, and steady ones of a slow page.
      pages[path] = { ...result, scripts: bytes, tries: runs.map(({ scores }) => scores.performance) };
      log.info({ path, ...result, scripts: bytes, tries: runs.map(({ scores }) => scores.performance) }, "measured a page");
    }
  } finally {
    signal.removeEventListener("abort", close);
    await browser.close();
  }
  const rounds = await tryUntil((tries) => tries.some(({ ms }) => ms <= INTERACTION_MS), async () => await touchPages(world));
  const slowest = rounds.reduce((best, next) => (next.ms < best.ms ? next : best));
  if (slowest.ms > INTERACTION_MS) misses.push(`${slowest.what} takes ${slowest.ms} ms to show an effect`);
  evidence({ pages, slowest });
  mustEqual("the targets that were missed", misses, []);
}

/** Tries again until it was good enough, or until the time is up. */
export async function tryUntil<T>(isEnough: (tries: readonly T[]) => boolean, attempt: () => Promise<T>): Promise<T[]> {
  const end = performance.now() + TRYING_MS;
  const tries = [await attempt()];
  while (!isEnough(tries) && performance.now() < end) tries.push(await attempt());
  return tries;
}

const report = z.object({
  runtimeError: z.object({ code: z.string(), message: z.string() }).optional(),
  categories: z.record(z.string(), z.object({ score: z.number().nullable(), auditRefs: z.array(z.object({ id: z.string(), weight: z.number() })) })),
  audits: z.record(z.string(), z.object({ title: z.string(), score: z.number().nullable(), numericValue: z.number().optional() })),
});

async function measure(address: string, port: number): Promise<Measured> {
  // It takes a while to load, and no other command needs it.
  const { default: lighthouse } = await import("lighthouse");
  const answer = await lighthouse(address, { port, output: "json", logLevel: "silent", onlyCategories: CATEGORIES, skipAudits: SKIPPED });
  const { runtimeError, categories, audits } = report.parse(answer?.lhr);
  must(runtimeError === undefined, `Lighthouse can't measure ${address}: ${runtimeError?.message ?? ""}`);
  const numberOf = (audit: string) => present(audits[audit]?.numericValue, `Lighthouse has no ${audit} for ${address}`);
  const scoreOf = (category: Category) => Math.round(100 * present(categories[category]?.score, `Lighthouse has no score for ${category} of ${address}`));
  const costly = CATEGORIES.filter((category) => category !== "performance").flatMap((category) => categories[category]?.auditRefs ?? []);
  return {
    scores: { performance: scoreOf("performance"), accessibility: scoreOf("accessibility"), "best-practices": scoreOf("best-practices"), seo: scoreOf("seo") },
    largestPaint: Math.round(numberOf("largest-contentful-paint")), layoutShift: numberOf("cumulative-layout-shift"),
    problems: costly.filter(({ id, weight }) => weight > 0 && (audits[id]?.score ?? 1) < 1).map(({ id }) => `${id}: ${audits[id]?.title ?? ""}`),
  };
}

/** The best speed of all runs, and the worst of what other programs have no influence on. */
export function summarize(runs: readonly Measured[]): Measured {
  const lowest = (read: (run: Measured) => number) => Math.min(...runs.map(read));
  const highest = (read: (run: Measured) => number) => Math.max(...runs.map(read));
  return {
    scores: {
      performance: highest(({ scores }) => scores.performance), accessibility: lowest(({ scores }) => scores.accessibility),
      "best-practices": lowest(({ scores }) => scores["best-practices"]), seo: lowest(({ scores }) => scores.seo),
    },
    largestPaint: lowest(({ largestPaint }) => largestPaint), layoutShift: highest(({ layoutShift }) => layoutShift),
    problems: [...new Set(runs.flatMap(({ problems }) => problems))],
  };
}

const isFast = ({ scores, largestPaint }: Measured) => scores.performance >= TARGETS.performance && largestPaint <= LARGEST_PAINT_MS;

export function missesOf({ scores, largestPaint, layoutShift, problems }: Measured): string[] {
  const low = CATEGORIES.filter((category) => scores[category] < TARGETS[category]);
  const reasons = low.some((category) => category !== "performance") ? ` because of ${problems.join(", ")}` : "";
  return [
    ...low.map((category) => `${category} is ${scores[category]} and not ${TARGETS[category]}${category === "performance" ? "" : reasons}`),
    ...(largestPaint > LARGEST_PAINT_MS ? [`the largest part appears after ${largestPaint} ms`] : []),
    ...(layoutShift > LAYOUT_SHIFT ? [`the layout shifts by ${layoutShift.toFixed(3)}`] : []),
  ];
}

/** The size of all scripts that a modern browser loads with the page, as they travel. */
export async function weighScripts(address: string, signal: AbortSignal): Promise<number> {
  const read = async (url: string) => {
    const response = await fetch(url, { signal });
    must(response.ok, `${url} answered with ${response.status}`);
    return await response.text();
  };
  const html = await read(address);
  const names = [...html.matchAll(/<script\b([^>]*)>/g)].map(([, attributes = ""]) => attributes).filter((attributes) => !/\bnomodule\b/i.test(attributes));
  const sources = new Set(names.flatMap((attributes) => /\bsrc="([^"]+)"/.exec(attributes)?.[1] ?? []));
  must(sources.size > 0, `${address} names no script`);
  const sizes = await Promise.all([...sources].map(async (source) => gzipSync(await read(new URL(source.replaceAll("&amp;", "&"), address).href)).length));
  return sizes.reduce((sum, size) => sum + size, 0);
}

const NOTE_INTERACTIONS = `window.slowest = { ms: 0, what: "nothing" };
new PerformanceObserver((list) => {
  for (const { duration, interactionId, name, target } of list.getEntries()) {
    if (interactionId > 0 && duration > window.slowest.ms) window.slowest = { ms: duration, what: name + " on " + (target?.outerHTML.slice(0, 120) ?? "something") + " of " + location.pathname };
  }
}).observe({ type: "event", durationThreshold: 16, buffered: true });`;
const slowestInteraction = z.object({ ms: z.number(), what: z.string() });
type Slowest = z.infer<typeof slowestInteraction>;

/** Uses some pages on a phone that is four times slower than this machine, and returns the slowest reaction. */
async function touchPages({ visit }: Web): Promise<Slowest> {
  const touch = async (path: string, use: (page: Page) => Promise<void>): Promise<Slowest> =>
    await visit("W18", path, async (page) => {
      const session = await page.context().newCDPSession(page);
      await session.send("Emulation.setCPUThrottlingRate", { rate: SLOWDOWN });
      await use(page);
      return slowestInteraction.parse(await page.evaluate("new Promise((resolve) => setTimeout(() => resolve(window.slowest), 500))"));
    }, { visitor: PHONE, prepare: (context) => context.addInitScript(NOTE_INTERACTIONS) });
  const found = [
    await touch("/", async (page) => {
      // A finger hits the label. The radio button behind it is only there for the keyboard and for screen readers.
      await page.getByRole("contentinfo").getByText("Dark", { exact: true }).tap();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).tap();
      await page.getByRole("dialog").getByText("No wallet found.").waitFor();
      await page.getByRole("dialog").getByRole("button", { name: "Close" }).tap();
    }),
    await touch("/claim", async (page) => {
      await page.getByRole("textbox", { name: "Address", exact: true }).pressSequentially("0x000000000000000000000000000000000000dead");
      await page.getByRole("button", { name: "Show payouts" }).tap();
      await page.getByText("No payouts for this address yet.").waitFor();
    }),
  ];
  return found.reduce((slowest, next) => (next.ms > slowest.ms ? next : slowest));
}
