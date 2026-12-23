import { gzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { startServer } from "../../testing/server.ts";
import type { TestServer } from "../../testing/server.ts";
import { blockingTime, inTurns, missesOf, summarize, weighScripts } from "./lighthouse.ts";
import type { Measured } from "./lighthouse.ts";

let site: TestServer | undefined;
afterEach(() => {
  vi.useRealTimers();
  return site?.stop();
});

const { signal } = new AbortController();
const CODE = "console.log('fig');".repeat(50);

async function serve(html: string, scripts: Record<string, string>) {
  site = await startServer(({ url = "" }) => {
    const body = url === "/" ? html : scripts[url];
    return body === undefined ? { status: 404, body: "gone" } : { body };
  });
  return `${site.url}/`;
}

it("counts every script that a modern browser loads, once and packed", async () => {
  const address = await serve(
    `<script src="/a.js?v=1&amp;b=2" async></script><script src="/b.js"></script><script src="/b.js" defer></script>
     <script noModule src="/old.js"></script><script>inline()</script>`,
    { "/a.js?v=1&b=2": CODE, "/b.js": "1", "/old.js": CODE },
  );
  expect(await weighScripts(address, signal)).toBe(gzipSync(CODE).length + gzipSync("1").length);
});

it("doesn't take a page without scripts, or one with a missing script, for a small one", async () => {
  await expect(weighScripts(await serve("<h1>Azara</h1>", {}), signal)).rejects.toThrow("names no script");
  site?.stop();
  await expect(weighScripts(await serve(`<script src="/gone.js"></script>`, {}), signal)).rejects.toThrow("/gone.js answered with 404");
});

const run = (performance: number, changes: Partial<Measured> = {}): Measured => ({
  scores: { performance, accessibility: 100, "best-practices": 100, seo: 100 }, byClock: performance, largestPaint: 1_000, layoutShift: 0, problems: [], ...changes,
});

it("counts what blocks a page after its first paint, in the time of the processor", () => {
  const main = { pid: 7, tid: 1 };
  const task = (thread: typeof main, ts: number, dur: number, tdur?: number) => ({ name: "RunTask", ...thread, ts, dur, tdur });
  const paint = { name: "firstContentfulPaint", ...main, ts: 100_000 };
  // The first one is over before the paint. The second one needs 120 ms on a phone, and another
  // program had the processor for the rest of its time. The third one is too short to block anything.
  const ofThePage = [task(main, 0, 90_000, 90_000), paint, task(main, 110_000, 400_000, 30_000), task(main, 600_000, 12_000, 12_000)];
  expect(blockingTime(ofThePage)).toBe(70);
  // Without a processor time, the clock has to do. Another thread blocks nothing.
  expect(blockingTime([...ofThePage, task(main, 700_000, 20_000), task({ pid: 7, tid: 2 }, 800_000, 500_000, 500_000)])).toBe(100);
  expect(() => blockingTime([])).toThrow("painted nothing");
});

it("takes the fastest run, because other programs can only slow a page down", () => {
  expect(missesOf(summarize([run(70, { largestPaint: 4_000 }), run(91, { largestPaint: 2_400 })]))).toEqual([]);
  expect(missesOf(summarize([run(70, { largestPaint: 4_000 }), run(89, { largestPaint: 2_600 })]))).toEqual([
    "performance is 89 and not 90", "the largest part appears after 2600 ms",
  ]);
});

it("measures only the slow pages again, in turns, and gives up after a quarter of an hour", async () => {
  vi.useFakeTimers();
  const speeds: Record<string, number[]> = { "/": [97], "/explore": [70, 85, 92], "/claim": [71, 72, 73, 74] };
  const order: string[] = [];
  const measured = await inTurns(Object.keys(speeds), (path) => {
    vi.advanceTimersByTime(140_000);
    order.push(path);
    return Promise.resolve(speeds[path]?.shift() ?? 0);
  }, (tries) => tries.some((speed) => speed >= 90));
  expect(order).toEqual(["/", "/explore", "/claim", "/explore", "/claim", "/explore", "/claim"]);
  expect([...measured]).toEqual([["/", [97]], ["/explore", [70, 85, 92]], ["/claim", [71, 72, 73]]]);
});

it("forgives nothing that went wrong in only one of the runs", () => {
  const broken = run(99, {
    scores: { performance: 99, accessibility: 96, "best-practices": 100, seo: 100 }, layoutShift: 0.2, problems: ["button-name: Buttons do not have an accessible name"],
  });
  expect(missesOf(summarize([broken, run(99)]))).toEqual([
    "accessibility is 96 and not 100 because of button-name: Buttons do not have an accessible name", "the layout shifts by 0.200",
  ]);
});
