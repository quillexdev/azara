// Opens the website as visitors do, each of them in a browser of its own. What they can't see is
// kept as well: errors of scripts, whatever the Content-Security-Policy blocks, and a picture of
// every page on which something went wrong.
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { chromium } from "@playwright/test";
import type { APIResponse, Browser, BrowserContext, BrowserContextOptions, Page, Route } from "@playwright/test";
import { pause } from "@azara/shared";
import type { Logger } from "@azara/shared";
import { PREVIEW_COOKIE, signPreview } from "../../../../../apps/web/lib/preview.ts";
import type { Api } from "../api.ts";
import { must, mustEqual } from "../check.ts";
import { Skipped } from "../runner.ts";
import type { BrowserWallet } from "./wallet.ts";

/** Each needs a few hundred megabytes. */
const PAGES_AT_ONCE = 4;
/** What a page asks of the API at once, and the others that open at the same moment. */
const ROOM = 12;
const LOAD_WITHIN_MS = 60_000;
/** For everything that a page does by itself, answers of the API included. */
export const PATIENCE_MS = 30_000;
const LOOK_AGAIN_MS = 50;
const PICTURE_WITHIN_MS = 15_000;
const TEXT_KEPT = 2_000;

/**
 * Somebody far from the time zone and the language of the site, and from those of its server. A page
 * that lets the browser decide how to write a date or a number shows here.
 */
const VISITOR: BrowserContextOptions = {
  viewport: { width: 1_280, height: 900 }, reducedMotion: "reduce", locale: "de-DE", timezoneId: "Pacific/Auckland",
};

/** The browser says that something was blocked, but not where. Runs in the page before anything else. */
const NAME_VIOLATIONS = `document.addEventListener("securitypolicyviolation", ({ target, effectiveDirective, blockedURI }) => {
  console.error(effectiveDirective + " blocks " + blockedURI + " in " + (target.outerHTML?.slice(0, 300) ?? "the page"));
});`;

/** React marks everything that it has brought to life. A click before that would get lost. */
const IS_ALIVE = `[...document.querySelectorAll("button, input, select, textarea")]
  .every((element) => Object.keys(element).some((key) => key.startsWith("__reactProps")))`;

export type VisitOptions = {
  wallet?: BrowserWallet;
  /** The width of the window, the language, and whatever else makes a visitor. */
  visitor?: BrowserContextOptions;
  /** Changes something before the page opens. */
  prepare?: (context: BrowserContext) => Promise<unknown>;
  /** Answers in the place of whoever is at this address. When it fails, the page sees a broken connection. */
  intercept?: { address: string | ((url: URL) => boolean); answer: (route: Route) => Promise<void> };
  /** What the server answers with, when it is not 200. */
  status?: number;
  /** Errors that belong to what this visit wants to see. */
  expected?: RegExp;
};

/**
 * Opens a page and closes it when `use` is done. Fails when `use` does, or when an error came up that
 * nobody expected. `flow` names the pictures.
 */
export type Visit = <T>(flow: string, path: string, use: (page: Page) => Promise<T>, options?: VisitOptions) => Promise<T>;

export type VisitsOptions = {
  /** The website, without a slash at its end. */
  url: string;
  /** Opens the site while it is still closed. */
  secret: string;
  api: Api;
  /** Where the pictures go. */
  folder: string;
  log: Logger;
  signal: AbortSignal;
};

/** Lets only so many work at the same time. The others wait in line. */
function createGate(limit: number): <T>(work: () => Promise<T>) => Promise<T> {
  let free = limit;
  const line: (() => void)[] = [];
  return async (work) => {
    if (free > 0) free -= 1;
    else await new Promise<void>((resolve) => line.push(resolve));
    try {
      return await work();
    } finally {
      const next = line.shift();
      if (next === undefined) free += 1;
      else next();
    }
  };
}

/** Starts a browser when somebody needs one, and a new one when it has crashed. */
function keepBrowser() {
  let current: Promise<Browser> | undefined;
  return {
    open: async (): Promise<Browser> => {
      const known = current;
      const opened = await known?.catch(() => undefined);
      if (opened?.isConnected() === true) return opened;
      // Several visits can notice a crash at the same time, and one new browser is enough for them.
      if (current === known || current === undefined) current = chromium.launch();
      return await current;
    },
    close: async (): Promise<void> => {
      await (await current?.catch(() => undefined))?.close();
    },
  };
}

export async function withVisits<T>(options: VisitsOptions, use: (visit: Visit) => Promise<T>): Promise<T> {
  const { signal, folder, api, url } = options;
  const browser = keepBrowser();
  const close = () => void browser.close();
  signal.addEventListener("abort", close, { once: true });
  const enter = createGate(PAGES_AT_ONCE);
  let failures = 0;
  const visit: Visit = (flow, target, work, change = {}) => enter(async () => {
    signal.throwIfAborted();
    await api.makeRoom(ROOM);
    const context = await (await browser.open()).newContext({ ...VISITOR, baseURL: url, ...change.visitor });
    try {
      const problems = await prepare(context, options, change);
      const page = await context.newPage();
      try {
        const response = await page.goto(target, { timeout: LOAD_WITHIN_MS });
        mustEqual(`the status of ${target}`, response?.status(), change.status ?? 200);
        await untilAlive(page, signal);
        const result = await work(page);
        mustEqual("what went wrong without a word to the visitor", problems, []);
        return result;
      } catch (error) {
        if (error instanceof Skipped || signal.aborted) throw error;
        failures += 1;
        throw await describeFailure(page, error, { ...options, flow, problems, picture: path.join(folder, `${flow}-failed-${failures}.png`) });
      }
    } finally {
      await context.close();
    }
  });
  try {
    return await use(visit);
  } finally {
    signal.removeEventListener("abort", close);
    await browser.close();
  }
}

/** The real answer to a request that was intercepted. A server can close a connection just when it is used, so this tries again. */
export const passOn = (route: Route): Promise<APIResponse> => route.fetch({ maxRetries: 3 });

/** Also needed after the visitor has gone to another page, unless the site has loaded that one by itself. */
export async function untilAlive(page: Page, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + PATIENCE_MS;
  while ((await page.evaluate(IS_ALIVE)) !== true) {
    must(Date.now() < deadline, "the page has buttons or fields that never came to life.");
    await pause(LOOK_AGAIN_MS, signal);
  }
}

/** Returns a list that fills up while the page is open. */
async function prepare(
  context: BrowserContext, { url, secret, api, log }: VisitsOptions, { wallet, prepare: change, intercept, expected, status }: VisitOptions,
): Promise<string[]> {
  const problems: string[] = [];
  const note = (problem: string) => {
    if (expected?.test(problem) !== true) problems.push(problem);
  };
  context.setDefaultTimeout(PATIENCE_MS);
  await context.addCookies([{ name: PREVIEW_COOKIE, value: signPreview(secret), url, httpOnly: true }]);
  await context.addInitScript(NAME_VIOLATIONS);
  context.on("console", (message) => {
    // The browser says this about every request that fails, without a word about which one it was.
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) note(`console: ${message.text()}`);
  });
  context.on("weberror", (error) => {
    note(`script: ${error.error().message}`);
  });
  // The RPC is somebody else's, and a page asks it again when it is busy.
  const isOurs = (address: string) => address.startsWith(`${url}/`) || address.startsWith(`${api.url}/`);
  context.on("request", (request) => {
    if (request.method() === "GET" && request.url().startsWith(`${api.url}/`)) api.countRead();
  });
  context.on("response", (response) => {
    if (response.status() >= 400 && response.status() !== status && isOurs(response.url())) note(`${response.status()} ${pathOf(response.url())}`);
  });
  context.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "failed";
    // The browser drops what it no longer needs, for example when the visitor goes on.
    if (reason !== "net::ERR_ABORTED" && isOurs(request.url())) note(`${reason} ${pathOf(request.url())}`);
  });
  await wallet?.install(context);
  await change?.(context);
  if (intercept !== undefined) {
    // Playwright doesn't catch what fails in here, so it would end the whole program.
    await context.route(intercept.address, (route) => intercept.answer(route).catch(async (error: unknown) => {
      if (context.isClosed()) return;
      log.warn({ err: error }, "could not answer a request that was intercepted");
      await route.abort().catch(() => undefined);
    }));
  }
  return problems;
}

/** Without the key that Next adds when it loads a page in advance. */
function pathOf(address: string): string {
  const url = new URL(address);
  url.searchParams.delete("_rsc");
  return `${url.pathname}${url.search}`;
}

type Failure = Pick<VisitsOptions, "log"> & { flow: string; problems: readonly string[]; picture: string };

/** The page is gone in a moment, so everything that explains the failure is kept now. */
async function describeFailure(page: Page, error: unknown, { log, flow, problems, picture }: Failure): Promise<Error> {
  const taken = await page.screenshot({ path: picture, fullPage: true, timeout: PICTURE_WITHIN_MS }).then(() => picture, () => "that could not be taken");
  const text = await page.innerText("body", { timeout: 1_000 }).catch(() => "nothing");
  const address = pathOf(page.url());
  log.warn({ flow, page: address, picture: taken, problems, text: text.slice(0, TEXT_KEPT) }, "what the page showed when it did not go on");
  const reason = shorten(error);
  const [problem] = problems.filter((one) => !reason.includes(one));
  return new Error(`${reason}${problem === undefined ? "" : ` Before that: ${problem}.`} On ${address}, picture ${taken}`, { cause: error });
}

/** Playwright writes many lines, in colours for a terminal. The first ones say what it was waiting for. */
export function shorten(error: unknown): string {
  const text = stripVTControlCharacters(error instanceof Error ? error.message : String(error));
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line !== "" && line !== "Call log:");
  const short = lines.slice(0, 4).join(" ").slice(0, 600);
  return /[.!?]$/.test(short) ? short : `${short}.`;
}
