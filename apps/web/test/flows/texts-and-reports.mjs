// Only for checks on the workbench: reads Docs, Security and the legal pages, and watches /status and
// /launch, in a real browser against the made-up API.
//
//   pnpm --filter @azara/web run pictures --scenarios live,closed,mismatch --then "node --input-type=module - < ../../apps/web/test/flows/texts-and-reports.mjs"
import { chromium, expect as base } from "@playwright/test";
import { getAddress } from "viem";
import { opensWhileClosed } from "../../apps/web/lib/gate.ts";
import { lookAround } from "./src/acceptance/web/look.ts";
import { launchOf } from "../../apps/web/test/fixture-launch.mjs";
import { address, FACTORY } from "../../apps/web/test/fixture-world.mjs";

const { SITE_URL, SCENARIO } = process.env;
const browser = await chromium.launch();
/** The workbench is slow while others use it. */
const expect = base.configure({ timeout: 30_000 });

const PHONE = { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true };
const TEXTS = ["/docs", "/docs/how-shares-are-calculated", "/docs/api", "/docs/contracts-and-addresses", "/docs/faq", "/security", "/terms", "/privacy"];
/** The time between two rounds of asking, and a little more. */
const ROUND_MS = 16_000;

async function open(path, { hasClock = false, ...options } = {}) {
  const context = await browser.newContext({ baseURL: SITE_URL, viewport: { width: 1280, height: 900 }, ...options });
  context.setDefaultTimeout(30_000);
  await context.addInitScript(() => {
    // The browser is silent about some of them.
    document.addEventListener("securitypolicyviolation", ({ effectiveDirective, blockedURI }) => {
      console.error(`${effectiveDirective} blocks ${blockedURI}`);
    });
    window.shift = 0;
    new window.PerformanceObserver((list) => {
      for (const { value } of list.getEntries()) window.shift += value;
    }).observe({ type: "layout-shift", buffered: true });
  });
  const page = await context.newPage();
  page.problems = [];
  page.on("pageerror", (error) => page.problems.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) page.problems.push(message.text());
  });
  if (hasClock) await page.clock.install();
  page.answer = await page.goto(path);
  return page;
}

const says = (page, text) => expect(page.getByText(text).first()).toBeVisible();
const title = (page) => page.getByRole("heading", { level: 1 });
const shiftOf = (page) => page.evaluate(() => window.shift);

/** Lets time pass, round after round, until the page says this. */
async function waitUntil(page, text) {
  await expect
    .poll(async () => {
      await page.clock.runFor(ROUND_MS);
      return await page.getByRole("main").innerText();
    })
    .toContain(text);
}

/** Lets the page hear these states of the launch, or nothing. */
const tellLaunch = (page, scenarioNow) =>
  page.route("**/v1/launch", (route) => {
    const scenario = scenarioNow();
    if (scenario === null) return route.abort();
    const json = launchOf(scenario, Math.floor(Date.now() / 1_000), "0".repeat(40));
    return route.fulfill({ json, headers: { "access-control-allow-origin": "*" } });
  });

const openFlows = {
  async "goes through a guide with the keyboard"() {
    const page = await open("/docs/how-shares-are-calculated");
    const stops = [];
    for (;;) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const { activeElement, body } = document;
        // After the last stop the keyboard leaves the page.
        if (activeElement === body) return null;
        const { outlineStyle, outlineWidth } = getComputedStyle(activeElement);
        return {
          text: (activeElement.getAttribute("aria-label") ?? activeElement.innerText).replace(/\s+/g, " ").trim(),
          isVisible: outlineStyle !== "none" && Number.parseFloat(outlineWidth) >= 2,
          isHere: activeElement.getAttribute("aria-current") === "page",
        };
      });
      if (stop === null) break;
      stops.push(stop);
    }
    expect(stops.filter(({ isVisible }) => !isVisible)).toEqual([]);
    expect(stops[0].text).toBe("Skip to content");
    expect(stops.filter(({ isHere }) => isHere).map(({ text }) => text)).toEqual(["Docs", "How shares are calculated"]);
    for (const text of ["Worked example", "Copy", "Table", "Next Lifecycle of an epoch"]) expect(stops.map((stop) => stop.text)).toContain(text);
    return page;
  },
  async "finds its way through the guides on a phone"() {
    const page = await open("/docs", PHONE);
    const guides = page.getByRole("navigation", { name: "Guides" });
    await page.getByText("All guides").tap();
    const guide = guides.getByRole("link", { name: "Fund from a contract or launchpad" });
    expect((await guide.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await guide.tap();
    await expect(page).toHaveURL(/\/docs\/fund-from-a-contract-or-launchpad$/);
    await expect(title(page)).toHaveText("Fund from a contract or launchpad");
    await expect(guides).toBeHidden();
    await page.locator("summary", { hasText: "On this page" }).tap();
    const last = page.getByRole("navigation", { name: "On this page" }).getByRole("link").last();
    const name = await last.innerText();
    await last.tap();
    await expect(page.getByRole("heading", { level: 2, name })).toBeInViewport();
    await page.getByRole("navigation", { name: "Previous and next guide" }).getByRole("link", { name: /^Next/ }).tap();
    await expect(title(page)).toHaveText("Recompute from the command line");
    return page;
  },
  async "copies code, and gives every heading an address"() {
    const page = await open("/docs/contracts-and-addresses", { permissions: ["clipboard-read", "clipboard-write"] });
    const block = page.getByRole("figure").filter({ hasText: "Ask the factory" });
    await block.getByRole("button", { name: "Copy" }).click();
    await expect(block.getByRole("button", { name: "Copied" })).toBeVisible();
    const copied = await page.evaluate(() => window.navigator.clipboard.readText());
    expect(copied).toBe(await block.getByRole("group").innerText());
    expect(copied).toContain(`cast call ${FACTORY} `);
    expect(copied).not.toContain("{{");
    await page.getByRole("heading", { name: "The network" }).getByRole("link").click();
    await expect(page).toHaveURL(/#the-network$/);
    return page;
  },
  async "shows the texts without JavaScript"() {
    const page = await open("/security", { javaScriptEnabled: false });
    await expect(page.getByRole("table", { name: "Properties of the second engine" })).toBeVisible();
    await expect(page.getByRole("table", { name: "The most that one epoch pays out" })).toBeVisible();
    await page.getByRole("navigation", { name: "On this page" }).getByRole("link", { name: "What has to go wrong" }).click();
    await expect(page).toHaveURL(/#what-has-to-go-wrong$/);
    return page;
  },
  async "leads old and wrong addresses back to the guides"() {
    const page = await open("/docs/overview");
    await expect(page).toHaveURL(/\/docs$/);
    for (const path of ["/docs/nothing", "/docs/faq/nothing"]) {
      expect((await page.goto(path)).status()).toBe(404);
      await expect(title(page)).toHaveText("We couldn't find that page.");
    }
    await page.getByRole("main").getByRole("link", { name: "Docs" }).click();
    await expect(title(page)).toHaveText("Overview");
    return page;
  },
  async "keeps /status still while the API misses a round, and says when nobody knows any more"() {
    const page = await open("/status", { ...PHONE, hasClock: true });
    await says(page, "Everything is working.");
    await says(page, "This page refreshes by itself.");
    const before = await shiftOf(page);
    await page.route("**/v1/status", (route) => route.abort());
    await waitUntil(page, "No answer just now.");
    await says(page, "Everything is working.");
    expect(await shiftOf(page)).toBe(before);
    await waitUntil(page, "Azara's server isn't answering.");
    const table = page.getByRole("table", { name: "Services" });
    await expect(table.getByText("Unknown").first()).toBeVisible();
    await expect(table.getByText("No answer")).toBeVisible();
    await expect(table.getByText("Down")).toHaveCount(0);
    await page.unroute("**/v1/status");
    await waitUntil(page, "Everything is working.");
    await page.context().setOffline(true);
    await waitUntil(page, "Your device is offline.");
    await page.context().setOffline(false);
    await waitUntil(page, "This page refreshes by itself.");
    return page;
  },
  async "names the latest epoch on /status, for as long as one is open"() {
    const page = await open("/status", { ...PHONE, hasClock: true });
    const fact = page.getByRole("definition").filter({ hasText: /^(Epoch|None)/ }).first();
    await expect(fact).toHaveText(/^Epoch \d+ of 0x[\da-fA-F]{4}…[\da-fA-F]{4}, open since \d{1,2}\s\w{3}\s\d{4}, \d\d:\d\d\sUTC$/);
    const answered = page.waitForResponse("**/v1/stats");
    await page.clock.runFor(ROUND_MS);
    const { latestOpenEpoch, ...others } = await (await answered).json();
    let stats = { ...others, latestOpenEpoch: null };
    await page.route("**/v1/stats", (route) => (stats === null ? route.abort() : route.fulfill({ json: stats, headers: { "access-control-allow-origin": "*" } })));
    await waitUntil(page, "None right now");
    stats = { ...others, latestOpenEpoch: null, epochsOpened: 0 };
    await waitUntil(page, "None yet");
    stats = { ...others, latestOpenEpoch };
    await waitUntil(page, `Epoch ${latestOpenEpoch.epochId} of`);
    // A round without an answer takes nothing away.
    stats = null;
    await page.clock.runFor(2 * ROUND_MS);
    await fact.getByRole("link").tap();
    await expect(page).toHaveURL(`${SITE_URL}/d/${latestOpenEpoch.distributor}/epochs/${latestOpenEpoch.epochId}`);
    await expect(title(page)).toHaveText(`Epoch ${latestOpenEpoch.epochId}`);
    return page;
  },
  async "tells the owner what to send, and nothing once the API is silent"() {
    const page = await open("/launch", { hasClock: true, permissions: ["clipboard-read", "clipboard-write"] });
    await says(page, "Watching the test network.");
    const treasury = getAddress(address("treasury"));
    let scenario = "waiting";
    await tellLaunch(page, () => scenario);
    await waitUntil(page, "Send 0.05 testnet ETH to deploy the contracts.");
    await expect(page.getByText(treasury, { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Copy address" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => window.navigator.clipboard.readText())).toBe(treasury);
    await expect(page.getByRole("img", { name: "Funding address as a QR code" })).toBeVisible();
    // Nothing on this page may change anything.
    expect(await page.getByRole("main").getByRole("button").count()).toBe(1);
    scenario = null;
    await waitUntil(page, "No answer just now.");
    await says(page, treasury);
    await waitUntil(page, "Don't send any funds until it is back.");
    await expect(page.getByText(treasury)).toHaveCount(0);
    scenario = "launch-running";
    await waitUntil(page, "Deploying and testing. Nothing to do.");
    return page;
  },
  async "brings a notice to an open page within a minute, and takes it away again"() {
    const page = await open("/docs", { hasClock: true });
    // The page counts its minute from the moment its scripts run.
    await page.waitForLoadState("networkidle");
    const shown = page.getByRole("complementary", { name: "Notice from Azara" });
    await expect(shown).toHaveCount(0);
    let notice = { text: "Claims are slow today.", since: 1_790_000_000 };
    await page.route("**/v1/config", async (route) => {
      if (notice === "silence") return await route.abort();
      const response = await route.fetch();
      return await route.fulfill({ response, json: { ...(await response.json()), notice } });
    });
    await page.clock.runFor(60_000);
    await expect(shown).toContainText("Claims are slow today.");
    // No answer is no reason to take it away.
    notice = "silence";
    await page.clock.runFor(120_000);
    await expect(shown).toBeVisible();
    notice = null;
    await expect.poll(async () => { await page.clock.runFor(ROUND_MS); return await shown.count(); }).toBe(0);
    return page;
  },
  async "keeps an open page while the network is away, and refreshes it afterwards"() {
    const path = `/d/${address("distributor Rose Garden")}`;
    const page = await open(path, { hasClock: true });
    await page.waitForLoadState("networkidle");
    let [refreshes, failures] = [0, 0];
    page.on("request", (request) => {
      if (request.headers().rsc === "1" && new URL(request.url()).pathname === path) refreshes += 1;
    });
    page.on("requestfailed", () => {
      failures += 1;
    });
    /** Lets time pass, round after round, until this has happened that often. */
    const until = (count, times) =>
      expect
        .poll(async () => {
          await page.clock.runFor(ROUND_MS);
          return count();
        })
        .toBeGreaterThanOrEqual(times);
    await until(() => refreshes, 2);
    await page.context().setOffline(true);
    failures = 0;
    await until(() => failures, 3);
    await expect(title(page)).toHaveText("Rose Garden");
    await page.context().setOffline(false);
    refreshes = 0;
    await until(() => refreshes, 1);
    return page;
  },
  async "gives every link an image, also those that lead nowhere"() {
    const distributor = `/d/${address("distributor Rose Garden")}`;
    const nobody = `/d/${address("nobody")}`;
    for (const path of ["/", "/docs/api", "/launch", distributor, `${distributor}/epochs/7`, nobody, "/d/nothing", `${distributor}/epochs/999`, `${distributor}/epochs/x`]) {
      const html = await (await fetch(SITE_URL + path)).text();
      const image = await fetch(/<meta property="og:image" content="([^"]*)"/.exec(html)?.[1] ?? "");
      const bytes = Buffer.from(await image.arrayBuffer());
      // A PNG begins with its size.
      expect([path, image.status, image.headers.get("content-type"), bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([path, 200, "image/png", 1_200, 630]);
    }
    return await open("/privacy");
  },
  async "loads little JavaScript, and nothing jumps"() {
    for (const path of ["/docs/how-shares-are-calculated", "/security", "/status", "/launch"]) {
      const page = await open(path, PHONE);
      await page.waitForLoadState("networkidle");
      const bytes = await page.evaluate(() =>
        performance.getEntriesByType("resource").filter(({ name }) => new URL(name).pathname.endsWith(".js")).reduce((sum, { encodedBodySize }) => sum + encodedBodySize, 0),
      );
      const shift = await shiftOf(page);
      console.log(`      ${path}: ${(bytes / 1_000).toFixed(0)} KB of JavaScript, layout shift ${shift.toFixed(3)}`);
      // The limit of docs/08 section 15 is for public pages, and only the owner opens /launch.
      if (path !== "/launch") expect(bytes).toBeLessThan(180_000);
      expect(shift).toBeLessThan(0.02);
      expect(page.problems).toEqual([]);
    }
    return await open("/terms");
  },
};

const closedFlows = {
  async "opens the texts before the site does, and links to nothing that is still closed"() {
    const page = await open("/");
    // The site counts as open until the API has answered the server for the first time.
    await expect
      .poll(async () => {
        await page.goto("/");
        return await page.getByRole("heading", { level: 1 }).innerText();
      }, { timeout: 60_000 })
      .toBe("Azara opens soon.");
    expect(await lookAround(page, "opening")).toEqual({ overflow: [], violations: [] });
    for (const path of TEXTS) {
      expect([path, (await page.goto(path)).status(), new URL(page.url()).pathname]).toEqual([path, 200, path]);
      const links = await page.evaluate(() => [...document.querySelectorAll("a[href]")].filter(({ origin }) => origin === window.location.origin).map(({ pathname }) => pathname));
      expect([path, links.filter((link) => link !== "/" && !opensWhileClosed(link))]).toEqual([path, []]);
    }
    await page.goto("/status");
    await expect(page).toHaveURL(`${SITE_URL}/`);
    return page;
  },
};

const mismatchedFlows = {
  async "asks for no funds while the settings of the site don't match its server"() {
    const page = await open("/launch", { hasClock: true });
    let scenario = null;
    await tellLaunch(page, () => scenario);
    for (const [waiting, detail] of [["waiting", "Waiting for 0.05 testnet ETH."], ["empty", "0.007 ETH is missing."]]) {
      scenario = waiting;
      await waitUntil(page, detail);
      await expect(page.getByRole("main")).toContainText("Don't send any funds.");
      await expect(page.getByRole("button", { name: "Copy address" })).toHaveCount(0);
      for (const name of ["treasury", "mainnet treasury"]) await expect(page.getByText(address(name))).toHaveCount(0);
    }
    scenario = "launch-running";
    await waitUntil(page, "Deploying and testing. Nothing to do.");
    return page;
  },
};

const flows = { closed: closedFlows, mismatch: mismatchedFlows }[SCENARIO] ?? openFlows;
const only = process.env.ONLY?.split(",");
let failed = 0;
for (const [name, flow] of Object.entries(flows)) {
  if (only !== undefined && !only.some((part) => name.includes(part))) continue;
  const started = Date.now();
  try {
    const page = await flow();
    expect(page.problems).toEqual([]);
    console.log(`ok    ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}: ${String(error).slice(0, 1_500)}`);
  }
  // An open page goes on asking, also after its flow has failed.
  for (const context of browser.contexts()) {
    for (const page of context.pages()) await page.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  }
}
await browser.close();
process.exit(failed === 0 ? 0 : 1);
