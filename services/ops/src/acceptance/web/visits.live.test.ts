// The browser of the suite, on small pages with one defect each.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { isPreview, PREVIEW_COOKIE } from "../../../../../apps/web/lib/preview.ts";
import { SECRET } from "../../testing/environment.ts";
import { Gone, startServer } from "../../testing/server.ts";
import type { Answer, TestServer } from "../../testing/server.ts";
import { log } from "../../testing/setup.ts";
import { createApi } from "../api.ts";
import { Skipped } from "../runner.ts";
import { passOn, shorten, withVisits } from "./visits.ts";
import type { Visit, VisitOptions } from "./visits.ts";

let web: TestServer;
let api: TestServer;
let folder: string;
let cookies: (string | undefined)[];
let pages: Record<string, Answer | (() => Promise<Answer>)>;

beforeAll(async () => {
  folder = mkdtempSync(path.join(tmpdir(), "azara-visits-"));
  web = await startServer(({ url = "", headers }) => {
    cookies.push(headers.cookie);
    const page = pages[url] ?? { status: 404, body: "<!DOCTYPE html>Nothing here." };
    return typeof page === "function" ? page() : page;
  });
  api = await startServer(() => ({ body: {} }));
});
afterAll(() => {
  web.stop();
  api.stop();
  rmSync(folder, { recursive: true });
});
beforeEach(() => {
  cookies = [];
  pages = {};
});

const html = (body: string, head = ""): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><link rel="icon" href="data:,">${head}</head><body>${body}</body></html>` });
const open = <T>(use: (visit: Visit) => Promise<T>, signal = new AbortController().signal) =>
  withVisits({ url: web.url, secret: SECRET, api: createApi({ url: api.url, pollMs: 5, signal }), folder, log, signal }, use);
const look = () => Promise.resolve("seen");

it("opens a closed site, and is somebody new every time", async () => {
  pages["/"] = html("<h1>Azara</h1>");
  await open(async (visit) => {
    await visit("W1", "/", async (page) => {
      expect(await page.getByRole("heading", { name: "Azara" }).count()).toBe(1);
      await page.context().addCookies([{ name: "mine", value: "1", url: web.url }]);
    });
    await visit("W1", "/", look);
  });
  const values = cookies.map((cookie = "") => new Map(cookie.split("; ").map((pair) => pair.split("=") as [string, string])));
  expect(values.map((pairs) => [isPreview(SECRET, pairs.get(PREVIEW_COOKIE)), pairs.has("mine")])).toEqual([[true, false], [true, false]]);
});

it("notices what a visitor would not", async () => {
  pages["/words"] = html(`<script>console.error("Hydration failed")</script>`);
  pages["/script"] = html(`<script>null.value</script>`);
  pages["/blocked"] = html(`<img src="https://elsewhere.example/a.png">`, `<meta http-equiv="Content-Security-Policy" content="img-src 'self'">`);
  pages["/missing"] = html(`<script src="/gone.js"></script>`);
  await open(async (visit) => {
    await expect(visit("W1", "/words", look)).rejects.toThrow("Hydration failed");
    await expect(visit("W1", "/script", look)).rejects.toThrow("Cannot read properties of null");
    await expect(visit("W1", "/blocked", look)).rejects.toThrow("img-src blocks https://elsewhere.example/a.png");
    await expect(visit("W1", "/missing", look)).rejects.toThrow("404 /gone.js");
    await expect(visit("W1", "/words", look, { expected: /Hydration/ })).resolves.toBe("seen");
    await expect(visit("W1", "/nowhere", look)).rejects.toThrow("the status of /nowhere is 404, not 200");
    await expect(visit("W1", "/nowhere", look, { status: 404 })).resolves.toBe("seen");
  });
});

it("keeps a picture of every failure, and says where it is", async () => {
  pages["/claim?address=0x1"] = html("<h1>Claim</h1>");
  const failure = await open((visit) => visit("W8", "/claim?address=0x1", (page) => page.getByRole("button", { name: "Claim all" }).click({ timeout: 300 }))).catch(String);
  const picture = path.join(folder, "W8-failed-1.png");
  expect(failure).toContain("Timeout 300ms exceeded");
  expect(failure).toContain("Claim all");
  expect(failure).toContain(`On /claim?address=0x1, picture ${picture}`);
  expect(existsSync(picture)).toBe(true);
  await expect(open((visit) => visit("W8", "/claim?address=0x1", () => Promise.reject(new Skipped("nothing to see"))))).rejects.toThrow(/^nothing to see$/);
  expect(existsSync(path.join(folder, "W8-failed-2.png"))).toBe(false);
});

it("waits until the page listens", async () => {
  pages["/"] = html(`<button id="one">Count</button> <p id="clicks">0</p><script>setTimeout(() => {
    const button = document.getElementById("one");
    button.__reactProps$x = {};
    button.onclick = () => { document.getElementById("clicks").textContent = "1"; };
  }, 400)</script>`);
  await open((visit) => visit("W1", "/", async (page) => {
    await page.getByRole("button").click();
    expect(await page.locator("#clicks").textContent()).toBe("1");
  }));
});

it("changes an answer on its way, and lives on when there is none", async () => {
  pages["/"] = html(`<script>const ask = () => fetch("/root").then((answer) => answer.text()).catch(() => "nothing");</script>`);
  const change: VisitOptions = { expected: /^net::ERR_FAILED \/root$/, intercept: { address: "**/root", answer: async (route) => {
    const response = await passOn(route);
    await route.fulfill({ response, body: `not ${await response.text()}` });
  } } };
  const breaks = () => Promise.reject(new Gone());
  const asked = Promise.withResolvers<undefined>();
  await open((visit) => visit("W11", "/", async (page) => {
    pages["/root"] = () => {
      pages["/root"] = { body: "right" };
      return breaks();
    };
    expect(await page.evaluate("ask()")).toBe("not right");
    pages["/root"] = breaks;
    expect(await page.evaluate("ask()")).toBe("nothing");
    // The visitor leaves before the next answer is there. Any error that nobody catches fails the run.
    pages["/root"] = () => {
      asked.resolve(undefined);
      return new Promise(() => undefined);
    };
    await page.evaluate("void ask()");
    await asked.promise;
  }, change));
});

it("goes on with a new browser when the old one is gone", async () => {
  pages["/"] = html("<h1>Azara</h1>");
  await open(async (visit) => {
    await expect(visit("W1", "/", (page) => page.context().browser()?.close() ?? Promise.resolve())).resolves.toBeUndefined();
    await expect(visit("W1", "/", look)).resolves.toBe("seen");
  });
});

it("ends with the program", async () => {
  pages["/"] = html("<h1>Azara</h1>");
  const stop = new AbortController();
  const waiting = open((visit) => visit("W1", "/", (page) => page.getByText("never").waitFor()), stop.signal);
  setTimeout(() => {
    stop.abort(new Error("stopped"));
  }, 1_500);
  await expect(waiting).rejects.toThrow();
});

it("keeps the first lines of what Playwright says", () => {
  const error = new Error("locator.click: Timeout 300ms exceeded.\nCall log:\n\u001b[2m  - waiting for getByRole('button')\u001b[22m\n");
  expect(shorten(error)).toBe("locator.click: Timeout 300ms exceeded. - waiting for getByRole('button').");
});
