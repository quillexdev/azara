// The look at every page, on a site with one page that is fine and others that are not.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { SECRET } from "../../testing/environment.ts";
import { startServer } from "../../testing/server.ts";
import type { TestServer } from "../../testing/server.ts";
import { log } from "../../testing/setup.ts";
import { createApi } from "../api.ts";
import type { Web } from "./shared.ts";
import { breakNoRule, fitEveryScreen, nameOf, takeTour } from "./tour.ts";
import type { Tour } from "./tour.ts";
import { withVisits } from "./visits.ts";

const { signal } = new AbortController();
let site: TestServer;
let api: TestServer;
let folder: string;
/** The page that only works at the second try. */
let tries = 0;

const page = (body: string) => ({ body: `<!DOCTYPE html><html lang="en"><head><title>Azara</title><link rel="icon" href="data:,">
  <style>@media (prefers-color-scheme: dark) { body { background: #000; color: #333; } }</style></head><body><main><h1>Azara</h1>${body}</main></body></html>` });

beforeAll(async () => {
  folder = mkdtempSync(path.join(tmpdir(), "azara-tour-"));
  site = await startServer(({ url }) => {
    if (url === "/wide") return page(`<div style="width: 800px">A line that no phone can show</div>`);
    if (url === "/slow") return tries++ === 0 ? { status: 503, body: "Not yet." } : page("<p>Here</p>");
    return url === "/gone" ? { status: 404, body: "Nothing here." } : page("<p>Fine</p>");
  });
  api = await startServer(() => ({ body: {} }));
});
afterAll(() => {
  site.stop();
  api.stop();
  rmSync(folder, { recursive: true });
});

it("names pictures after their pages", () => {
  expect(["/", "/docs/how-shares-are-calculated", "/explore?q=nothing-has-this-name", "/claim?address=0x12"].map(nameOf)).toEqual([
    "home", "docs-how-shares-are-calculated", "explore-q-nothing-has-this-name", "claim-address-0x12",
  ]);
});

it("finds what is wrong on a page, in which width and which theme", { timeout: 120_000 }, async () => {
  const options = { url: site.url, secret: SECRET, api: createApi({ url: api.url, pollMs: 5, signal }), folder, log, signal };
  const stops = ["/wide", "/slow", "/gone"].map((address) => ({ name: nameOf(address), path: address }));
  const tour = await withVisits(options, (visit) => takeTour({ folder, log, signal, visit } as Web, stops));

  expect(tour).toMatchObject({ stops: 3, pictures: 16 });
  // 800 pixels fit from 1280 on.
  expect(tour.overflow.map((found) => found.split(":")[0])).toEqual(["wide-360-light", "wide-768-light", "wide-360-dark", "wide-768-dark"]);
  // Dark grey on black can't be read, and each page says so once for all widths.
  expect(tour.violations).toHaveLength(2);
  for (const violation of tour.violations) expect(violation).toMatch(/^color-contrast .+, on \w+-360-dark \w+-1280-dark$/);
  const gone = expect.stringContaining("gone: the status of /gone is 404, not 200") as string;
  expect(tour.failed).toEqual([gone]);
  expect(tour.repeatedAfter.sort()).toEqual([gone, expect.stringContaining("slow: the status of /slow is 503, not 200")]);
  expect(["wide-360-light.png", "slow-1920-dark.png"].map((name) => existsSync(path.join(folder, "pages", name)))).toEqual([true, true]);

  const judge = async (flow: typeof breakNoRule, found: Tour) => {
    let evidence = {};
    await flow({ folder, tour: () => Promise.resolve(found) } as Web, { transaction: () => undefined, evidence: (seen) => { evidence = seen; } });
    return evidence;
  };
  const clean: Tour = { stops: 1, pictures: 8, overflow: [], violations: [], repeatedAfter: [], failed: [] };
  await expect(judge(breakNoRule, tour)).rejects.toThrow("/gone");
  await expect(judge(breakNoRule, { ...tour, failed: [] })).rejects.toThrow("color-contrast");
  await expect(judge(fitEveryScreen, { ...tour, failed: [] })).rejects.toThrow("wide-360-light");
  expect(await judge(breakNoRule, clean)).not.toHaveProperty("repeatedAfter");
  expect(await judge(fitEveryScreen, { ...clean, repeatedAfter: ["home: slow"] })).toMatchObject({ pictures: 8, repeatedAfter: ["home: slow"] });
});
