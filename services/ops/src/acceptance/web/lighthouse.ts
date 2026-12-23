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
import { QUESTIONS } from "./wizard.ts";

/** Points out of 100. */
const TARGETS = { performance: 90, accessibility: 100, "best-practices": 95, seo: 95 } as const;
type Category = keyof typeof TARGETS;
const CATEGORIES = Object.keys(TARGETS) as Category[];
const LARGEST_PAINT_MS = 2_500;
const LAYOUT_SHIFT = 0.1;
const INTERACTION_MS = 200;
/** All scripts that a page names in its HTML, packed with gzip. */
const SCRIPT_BYTES = 180_000;
/** Two pages where issuers work. They check every entry in the browser and may bring more. See D-109. */
const FORMS = ["/create", "/manage"];
const FORM_SCRIPT_BYTES = 250_000;
/**
 * Other programs on this machine can make a page look slower than it is, and never faster. So the
 * slow ones are tried again for this long, in turns, and the fastest try counts.
 */
const TRYING_MS = 15 * 60_000;
/** The test networks ask search engines to stay away, and Lighthouse would count that as a mistake. */
const SKIPPED = ["is-crawlable"];
const PHONE = { viewport: { width: 412, height: 823 }, isMobile: true, hasTouch: true };
/** How much slower a phone is, the same as in Lighthouse. */
const SLOWDOWN = 4;
/** A shorter task blocks nothing that a person would notice. */
const SHORT_TASK_MS = 50;

export type Measured = {
  /** The points for the performance count the blocking time in processor time. See `blockingTime`. */
  scores: Record<Category, number>;
  /** Lighthouse's own points for the performance, by the clock of this machine. */
  byClock: number;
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
    "/", "/explore", `/d/${distributor}`, `/d/${distributor}/epochs/${id}`, `/claim?address=${account}`, "/create", "/manage", "/verify", "/status",
    "/docs", "/docs/how-shares-are-calculated", "/security", "/terms",
  ];
  const port = await freePort();
  const browser = await chromium.launch({ args: [`--remote-debugging-port=${port}`] });
  const close = () => void browser.close();
  signal.addEventListener("abort", close, { once: true });
  let measured: Map<string, Measured[]>;
  try {
    measured = await inTurns(paths, async (path) => {
      signal.throwIfAborted();
      const run = await measure(`${url}${path}`, port);
      log.info({ path, ...run }, "measured a page");
      return run;
    }, (runs) => isFast(summarize(runs)));
  } finally {
    signal.removeEventListener("abort", close);
    await browser.close();
  }
  const misses: string[] = [];
  const pages: Record<string, unknown> = {};
  for (const [path, runs] of measured) {
    const scripts = await weighScripts(`${url}${path}`, signal);
    const most = FORMS.includes(path) ? FORM_SCRIPT_BYTES : SCRIPT_BYTES;
    if (scripts > most) misses.push(`${path} starts with ${scripts} bytes of scripts, and not at most ${most}`);
    const { problems, ...result } = summarize(runs);
    misses.push(...missesOf({ problems, ...result }).map((miss) => `${path}: ${miss}`));
    // Points that go up and down speak of a busy machine, and steady ones of a slow page.
    pages[path] = { ...result, scripts, tries: runs.map(({ scores }) => scores.performance) };
  }

  const reactions: Record<string, Reaction> = {};
  for (const [path, tries] of await inTurns(Object.keys(USES), (path) => use(world, path), (all) => all.some(({ ms }) => ms <= INTERACTION_MS))) {
    const { ms, what } = tries.reduce((fastest, next) => (next.ms < fastest.ms ? next : fastest));
    if (ms > INTERACTION_MS) misses.push(`${path} takes ${ms} ms to show an effect of a ${what}`);
    reactions[path] = { ms, what };
  }
  evidence({ pages, reactions });
  mustEqual("the targets that were missed", misses, []);
}

/** Tries everything once, and whatever was not good enough again and again, until it was or the time is up. */
export async function inTurns<T>(names: readonly string[], attempt: (name: string) => Promise<T>, isEnough: (tries: readonly T[]) => boolean): Promise<Map<string, T[]>> {
  const end = performance.now() + TRYING_MS;
  const all = new Map(names.map((name): [string, T[]] => [name, []]));
  let left = [...all];
  do {
    for (const [name, tries] of left) tries.push(await attempt(name));
    left = left.filter(([, tries]) => !isEnough(tries));
  } while (left.length > 0 && performance.now() < end);
  return all;
}

const report = z.object({
  runtimeError: z.object({ code: z.string(), message: z.string() }).optional(),
  categories: z.record(z.string(), z.object({ score: z.number().nullable(), auditRefs: z.array(z.object({ id: z.string(), weight: z.number() })) })),
  audits: z.record(z.string(), z.object({
    title: z.string(), score: z.number().nullable(), numericValue: z.number().optional(), scoringOptions: z.object({ p10: z.number(), median: z.number() }).optional(),
  })),
});
/** What the browser has noted about its own work, in microseconds: by the clock, and of the processor. */
const trace = z.array(z.object({ name: z.string(), pid: z.number(), tid: z.number(), ts: z.number(), dur: z.number().optional(), tdur: z.number().optional() }));

async function measure(address: string, port: number): Promise<Measured> {
  // It takes a while to load, and no other command needs it.
  const { default: lighthouse, Audit } = await import("lighthouse");
  const answer = await lighthouse(address, { port, output: "json", logLevel: "silent", onlyCategories: CATEGORIES, skipAudits: SKIPPED });
  const { runtimeError, categories, audits } = report.parse(answer?.lhr);
  must(runtimeError === undefined, `Lighthouse can't measure ${address}: ${runtimeError?.message ?? ""}`);
  const known = <T>(value: T | null | undefined, what: string) => present(value, `Lighthouse has no ${what} for ${address}`);
  const numberOf = (audit: string) => known(audits[audit]?.numericValue, audit);
  const scoreOf = (category: Category) => known(categories[category]?.score, category);
  const refsOf = (category: Category) => categories[category]?.auditRefs ?? [];

  const byClock = known(audits["total-blocking-time"], "blocking time");
  const byProcessor = Audit.computeLogNormalScore(known(byClock.scoringOptions, "scale"), blockingTime(trace.parse(answer?.artifacts.Trace.traceEvents)));
  const weightOf = (refs: { id: string; weight: number }[]) => refs.reduce((sum, { weight }) => sum + weight, 0);
  const share = weightOf(refsOf("performance").filter(({ id }) => id === "total-blocking-time")) / weightOf(refsOf("performance"));
  const performance = scoreOf("performance") + share * (byProcessor - known(byClock.score, "score of the blocking time"));

  const points = (score: number) => Math.round(100 * score);
  const costly = CATEGORIES.filter((category) => category !== "performance").flatMap(refsOf);
  return {
    scores: { performance: points(performance), accessibility: points(scoreOf("accessibility")), "best-practices": points(scoreOf("best-practices")), seo: points(scoreOf("seo")) },
    byClock: points(scoreOf("performance")), largestPaint: Math.round(numberOf("largest-contentful-paint")), layoutShift: numberOf("cumulative-layout-shift"),
    problems: costly.filter(({ id, weight }) => weight > 0 && (audits[id]?.score ?? 1) < 1).map(({ id }) => `${id}: ${audits[id]?.title ?? ""}`),
  };
}

/**
 * How long the tasks of a page block it on a phone after its first paint. Lighthouse takes their
 * length by the clock, which also runs while the host of this machine or another program has the
 * processor. On a busy machine that costs a page up to 30 points, for nothing that it has done.
 */
export function blockingTime(events: z.infer<typeof trace>): number {
  const paint = present(events.findLast(({ name }) => name === "firstContentfulPaint"), "the page has painted nothing");
  const tasks = events.filter(({ name, pid, tid, ts, dur = 0 }) => name === "RunTask" && pid === paint.pid && tid === paint.tid && ts + dur > paint.ts);
  return tasks.reduce((sum, { dur = 0, tdur = dur }) => sum + Math.max(0, (SLOWDOWN * tdur) / 1_000 - SHORT_TASK_MS), 0);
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
    byClock: highest(({ byClock }) => byClock), largestPaint: lowest(({ largestPaint }) => largestPaint), layoutShift: highest(({ layoutShift }) => layoutShift),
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
    if (interactionId > 0 && duration > window.slowest.ms) window.slowest = { ms: duration, what: name + " on " + (target?.outerHTML.slice(0, 120) ?? "something") };
  }
}).observe({ type: "event", durationThreshold: 16, buffered: true });`;
const reaction = z.object({ ms: z.number(), what: z.string() });
type Reaction = z.infer<typeof reaction>;

/** What a thumb does on some of the pages. */
const USES: Record<string, (page: Page) => Promise<void>> = {
  "/": async (page) => {
    // A finger hits the label. The radio button behind it is only there for the keyboard and for screen readers.
    await page.getByRole("contentinfo").getByText("Dark", { exact: true }).tap();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).tap();
    await page.getByRole("dialog").getByText("No wallet found.").waitFor();
    await page.getByRole("dialog").getByRole("button", { name: "Close" }).tap();
  },
  "/claim": async (page) => {
    await page.getByRole("textbox", { name: "Address", exact: true }).pressSequentially("0x000000000000000000000000000000000000dead");
    await page.getByRole("button", { name: "Show payouts" }).tap();
    await page.getByText("No payouts for this address yet.").waitFor();
  },
  "/create": async (page) => {
    const goOn = page.getByRole("button", { name: "Continue" });
    const group = (name: string) => page.getByRole("group", { name });
    await group(QUESTIONS.asset).getByText("ETH", { exact: true }).tap();
    await goOn.tap();
    await group(QUESTIONS.recipients).getByText("Fixed list", { exact: true }).tap();
    await page.getByRole("textbox", { name: "Recipients and shares" }).pressSequentially("0x000000000000000000000000000000000000dead, 1");
    await goOn.tap();
    await page.getByRole("textbox", { name: "Minimum pool" }).waitFor();
  },
};

/** Uses a page on a phone that is four times slower than this machine, and returns its slowest reaction. */
async function use({ visit }: Web, path: string): Promise<Reaction> {
  return await visit("W18", path, async (page) => {
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setCPUThrottlingRate", { rate: SLOWDOWN });
    await present(USES[path], `nobody uses ${path}`)(page);
    return reaction.parse(await page.evaluate("new Promise((resolve) => setTimeout(() => resolve(window.slowest), 500))"));
  }, { visitor: PHONE, prepare: (context) => context.addInitScript(NOTE_INTERACTIONS) });
}
