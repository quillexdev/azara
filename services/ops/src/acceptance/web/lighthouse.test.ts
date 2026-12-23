import { gzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { startServer } from "../../testing/server.ts";
import type { TestServer } from "../../testing/server.ts";
import { missesOf, summarize, tryUntil, weighScripts } from "./lighthouse.ts";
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
  scores: { performance, accessibility: 100, "best-practices": 100, seo: 100 }, largestPaint: 1_000, layoutShift: 0, problems: [], ...changes,
});

it("takes the fastest run, because other programs can only slow a page down", () => {
  expect(missesOf(summarize([run(70, { largestPaint: 4_000 }), run(91, { largestPaint: 2_400 })]))).toEqual([]);
  expect(missesOf(summarize([run(70, { largestPaint: 4_000 }), run(89, { largestPaint: 2_600 })]))).toEqual([
    "performance is 89 and not 90", "the largest part appears after 2600 ms",
  ]);
});

it("tries a slow page again for two minutes, and a fast one not at all", async () => {
  vi.useFakeTimers();
  const speeds = [70, 95, 80, 85];
  const next = () => {
    vi.advanceTimersByTime(50_000);
    return Promise.resolve(speeds.shift());
  };
  expect(await tryUntil((tries) => tries.includes(95), next)).toEqual([70, 95]);
  expect(await tryUntil((tries) => tries.includes(80), next)).toEqual([80]);
  expect(await tryUntil(() => false, next)).toEqual([85, undefined, undefined]);
});

it("forgives nothing that went wrong in only one of the runs", () => {
  const broken = run(99, {
    scores: { performance: 99, accessibility: 96, "best-practices": 100, seo: 100 }, layoutShift: 0.2, problems: ["button-name: Buttons do not have an accessible name"],
  });
  expect(missesOf(summarize([broken, run(99)]))).toEqual([
    "accessibility is 96 and not 100 because of button-name: Buttons do not have an accessible name", "the layout shifts by 0.200",
  ]);
});
