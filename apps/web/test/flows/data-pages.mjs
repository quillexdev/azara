// Only for checks on the workbench: uses /explore, the pages of distributors and epochs, and /verify
// in a real browser, against the made-up API and chain.
//
//   pnpm --filter @azara/web run pictures --then "node --input-type=module - < ../../apps/web/test/flows/data-pages.mjs"
//
// ONLY="payouts,release" runs the flows whose names contain one of these words. PATIENCE=90 waits up to
// 90 seconds for everything, which helps while others keep the workbench busy.
import { readFile } from "node:fs/promises";
import { computeEpoch, keccak256Hex, readLedgerHeader, writeLedger } from "@azara/protocol";
import { chromium, expect as base } from "@playwright/test";
import { getAddress } from "viem";
import { amountText } from "../../apps/web/lib/format.ts";
import { address, VISITOR, WETH } from "../../apps/web/test/fixture-world.mjs";

const { SITE_URL, WALLET_SCRIPT } = process.env;
const wallet = await readFile(WALLET_SCRIPT, "utf8");
const API = `http://localhost:${/FIXTURE_PORT = (\d+)/.exec(wallet)?.[1]}`;
const browser = await chromium.launch();
const patience = Number(process.env.PATIENCE ?? 20) * 1_000;
const expect = base.configure({ timeout: patience });

const ROSE = address("distributor Rose Garden");
const FERN = address("distributor The Fern and Bracken Exchange Fee Return");
const SAGE = address("distributor Sage Collective");
const FOXGLOVE = address("distributor Foxglove");
const LARKSPUR = address("distributor Larkspur");
const PRIMROSE = address("distributor Primrose");
const [MEADOW_5, MEADOW_6, MEADOW_7, MEADOW_9, MEADOW_10, MEADOW_11] = [5, 6, 7, 9, 10, 11].map((number) => address(`distributor Meadow ${number}`));
const ROSE_6 = `/d/${ROSE}/epochs/6`;

const get = async (path) => await (await fetch(`${API}/v1${path}`)).json();
const ledgerOf = async (path) => {
  const { dataHash } = await get(path);
  return { dataHash, bytes: Buffer.from(await (await fetch(`${API}/v1/ledgers/${dataHash}`)).arrayBuffer()) };
};

async function open(path, { hasWallet = false, waitUntil = "load", prepare, ...options } = {}) {
  const context = await browser.newContext({ baseURL: SITE_URL, viewport: { width: 1280, height: 900 }, ...options });
  context.setDefaultTimeout(patience);
  if (hasWallet) await context.addInitScript({ content: wallet });
  // The browser is silent about some of them.
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", ({ effectiveDirective, blockedURI }) => {
      console.error(`${effectiveDirective} blocks ${blockedURI}`);
    });
  });
  const page = await context.newPage();
  page.problems = [];
  page.on("pageerror", (error) => page.problems.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) page.problems.push(message.text());
  });
  await prepare?.(page);
  await page.goto(path, { waitUntil });
  return page;
}

/** Whatever the router asks the server for waits from `hold()` until `release()`, like on a slow network. */
async function slowNetwork(page) {
  let answer = Promise.withResolvers();
  answer.resolve();
  await page.route((url) => url.searchParams.has("_rsc"), async (route) => {
    await answer.promise;
    await route.continue();
  });
  return {
    hold: () => { answer = Promise.withResolvers(); },
    release: () => { answer.resolve(); },
  };
}

const recompute = (page) => page.getByRole("button", { name: "Recompute" }).first();
const says = (page, text) => expect(page.getByText(text, { exact: true }).first()).toBeVisible();
const rows = (page, caption) => page.getByRole("table", { name: caption, exact: true }).getByRole("row");
/** Every address that can be copied there, from top to bottom. */
const addressesIn = (place) =>
  place.getByRole("button", { name: /^Copy/ }).evaluateAll((buttons) => buttons.map(({ title }) => title.toLowerCase()));

const weth = (value) => `${amountText(value, WETH.decimals).short} WETH`;
/** A shortened amount carries all of its digits too, out of sight. */
const SHOWN = { useInnerText: true };
const selectorOf = (signature) => keccak256Hex(Buffer.from(signature)).slice(0, 10);

/** Asks the chain or sends something, past the page. */
async function rpc(method, call) {
  const response = await fetch(`${API}/rpc`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [call] }) });
  return (await response.json()).result;
}

const balanceOf = async (account) => BigInt(await rpc("eth_call", { to: WETH.address, data: `${selectorOf("balanceOf(address)")}${account.slice(2).padStart(64, "0")}` }));

/** In the window that a button has just opened. */
async function connect(page) {
  const dialog = page.getByRole("dialog", { name: "Connect a wallet" });
  await dialog.getByRole("button", { name: "Fixture Wallet" }).click();
  await expect(dialog).toBeHidden();
}

/** Whatever the contract refuses, it refuses because a transfer didn't go through. */
async function refuseTransfers(route) {
  const response = await route.fetch();
  const answers = await response.json();
  const refuse = (answer) => (answer.error === undefined ? answer : { ...answer, error: { ...answer.error, data: selectorOf("TransferFailed()") } });
  await route.fulfill({ response, json: Array.isArray(answers) ? answers.map(refuse) : refuse(answers) });
}

async function saved(page, press) {
  const [download] = await Promise.all([page.waitForEvent("download"), press()]);
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

/** Lets every answer of the chain through `change`, which gets the method, the request and the result. */
const changeChain = (change) => async (page) => {
  await page.route(`${API}/rpc`, async (route) => {
    const response = await route.fetch();
    const asked = route.request().postDataJSON();
    const requests = Array.isArray(asked) ? asked : [asked];
    const answers = await response.json();
    const changed = (Array.isArray(answers) ? answers : [answers]).map((answer) => {
      const request = requests.find(({ id }) => id === answer.id);
      return { ...answer, result: change(request, answer.result) };
    });
    await route.fulfill({ response, json: Array.isArray(answers) ? changed : changed[0] });
  });
};

const flows = {
  async "finds distributors without JavaScript"() {
    const page = await open("/explore", { javaScriptEnabled: false });
    await expect(rows(page, "Distributors").first().getByRole("columnheader").last()).toHaveText("Period ends");
    await expect(page.getByRole("link", { name: "Sage Collective" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Meadow 18" })).toHaveCount(0); // the oldest one is on the second page
    await page.getByRole("searchbox", { name: "Name, token symbol or address" }).fill("rose garden");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/\/explore\?.*q=rose\+garden/);
    await expect(page.getByRole("link", { name: "Rose Garden" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Meadow/ })).toHaveCount(0);
    await page.goto("/explore");
    await page.getByRole("link", { name: "Next page" }).click();
    await expect(page.getByRole("link", { name: "First page" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Meadow 18" })).toBeVisible();
    return page;
  },
  async "keeps the filters in the link, also on the way back"() {
    const page = await open("/explore");
    await page.getByRole("combobox", { name: "Order" }).selectOption({ label: "Most claimed" });
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/sort=claimed/);
    await page.goBack();
    await expect(page).toHaveURL(/\/explore$/);
    await expect(page.getByRole("combobox", { name: "Order" })).toHaveValue("");
    return page;
  },
  async "keeps what somebody types while a search is on its way"() {
    const page = await open("/explore");
    const search = page.getByRole("searchbox", { name: "Name, token symbol or address" });
    const hasTyped = Promise.withResolvers();
    await page.route(/\/explore\?q=rose/, async (route) => {
      await hasTyped.promise;
      await route.continue();
    });
    await search.fill("rose garden");
    await page.getByRole("button", { name: "Search" }).click();
    await search.fill("meadow");
    hasTyped.resolve();
    await expect(page.getByRole("link", { name: /Meadow/ })).toHaveCount(0);
    await expect(page).toHaveURL(/q=rose\+garden$/);
    await expect(search).toHaveValue("meadow");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/q=meadow$/);
    await page.goBack();
    await expect(search).toHaveValue("rose garden");
    return page;
  },
  async "reads out what a search has found, and nothing else"() {
    const page = await open("/explore");
    const form = page.getByRole("search", { name: "Distributors" });
    const field = form.getByRole("searchbox", { name: "Name, token symbol or address" });
    const press = form.getByRole("button", { name: "Search" });
    const said = form.locator("[aria-live=polite]");
    await expect(said).toHaveCount(1);
    await said.evaluate((element) => {
      window.heard = [];
      new window.MutationObserver(() => { if (element.textContent !== "") window.heard.push(element.textContent); }).observe(element, { childList: true, characterData: true, subtree: true });
    });
    const heard = [];
    const hears = async (sentence) => {
      heard.push(sentence);
      await expect.poll(() => page.evaluate(() => window.heard)).toEqual(heard);
    };
    const { items } = await get("/distributors?q=meadow&limit=100");
    await field.fill("rose garden");
    await press.click();
    await hears("1 distributor matches “rose garden”.");
    await expect(press).toBeFocused();
    await press.click(); // the same once more
    await hears("1 distributor matches “rose garden”.");
    await field.fill("meadow");
    await form.getByLabel("Order").selectOption({ label: "Most claimed" });
    await press.click();
    await hears(`${items.length} distributors match “meadow”, the most claimed first.`);
    await field.fill("nobody has this name");
    await press.click();
    await hears("Nothing matches “nobody has this name”.");
    await field.fill("");
    await press.click();
    await hears("More than 25 distributors, the most claimed first.");
    await page.goBack();
    await expect(field).toHaveValue("nobody has this name");
    await page.getByRole("link", { name: "Show all distributors" }).click();
    await expect(field).toHaveValue("");
    await expect(said).toHaveText("");
    expect(await page.evaluate(() => window.heard)).toEqual(heard);
    // One that the list leaves out, and one that is only missing because of the chosen asset.
    const { asset } = await get(`/distributors/${ROSE}`);
    await field.fill(ROSE);
    await form.getByLabel("Asset").selectOption({ label: asset.symbol === "ETH" ? "USDG" : "ETH" });
    await press.click();
    await expect(said).toHaveText(/^No distributor that pays out \w+ matches 0x\w{4}…\w{4}\.$/);
    await expect(page.getByText("This distributor isn't listed.")).toHaveCount(0);
    return page;
  },
  async "shows that the next page is on its way"() {
    const page = await open("/explore");
    const network = await slowNetwork(page);
    const line = page.locator("body > .on-its-way");
    /** How much of the window the line has crossed after so many milliseconds. */
    const reachAt = (time) => line.evaluate((element, now) => {
      const [animation] = element.getAnimations();
      animation.pause();
      animation.currentTime = now;
      const { top, left, width } = element.getBoundingClientRect();
      return { top, left, reach: width / document.documentElement.clientWidth };
    }, time);
    for (const [link, title] of [
      [page.getByRole("link", { name: /^Rose Garden/ }), "Rose Garden"],
      [page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Claim" }), "Claim"],
      [page.getByRole("contentinfo").getByRole("link", { name: "Verify" }), "Verify"],
    ]) {
      network.hold();
      await link.scrollIntoViewIfNeeded();
      const place = await link.boundingBox();
      await link.click({ noWaitAfter: true });
      await expect(line).toBeVisible();
      await expect(line).toHaveAttribute("aria-hidden", "true");
      expect(await link.boundingBox()).toEqual(place);
      // Nothing flashes when a page is there at once, and the line never claims that it has arrived.
      expect(await reachAt(149)).toEqual({ top: 0, left: 0, reach: 0 });
      const [early, late] = [await reachAt(1_000), await reachAt(60_000)];
      expect(early.reach).toBeGreaterThan(0.1);
      expect(early.reach).toBeLessThan(late.reach);
      expect(late.reach).toBeCloseTo(0.9);
      network.release();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
      await expect(line).toHaveCount(0);
    }
    // With less motion it is simply there.
    await page.emulateMedia({ reducedMotion: "reduce" });
    network.hold();
    await page.getByRole("link", { name: "Explore" }).first().click({ noWaitAfter: true });
    await expect(line).toBeVisible();
    expect(await reachAt(149)).toMatchObject({ reach: 0 });
    expect((await reachAt(151)).reach).toBeCloseTo(0.9);
    network.release();
    await expect(line).toHaveCount(0);
    // A new tab and a place on the same page leave nobody waiting here.
    network.hold();
    const explore = page.getByRole("banner").getByRole("link", { name: "Explore" });
    const [tab] = await Promise.all([page.context().waitForEvent("page"), explore.click({ modifiers: ["ControlOrMeta"] })]);
    await tab.close();
    await expect(line).toHaveCount(0);
    await page.goto("/docs/roles-and-limits");
    await page.getByRole("main").locator("p a[href='/docs/roles-and-limits#limits-of-one-epoch']").first().click();
    await expect(page).toHaveURL(/#limits-of-one-epoch$/);
    await expect(line).toHaveCount(0);
    return page;
  },
  async "recomputes an epoch, and looks up a share"() {
    const page = await open(ROSE_6);
    const asked = [];
    page.on("request", (request) => asked.push(request.url()));
    await recompute(page).click();
    await says(page, "Match");
    expect(asked.some((url) => url === `${API}/rpc`)).toBe(true);
    await says(page, "Your browser reached the same root that is stored on chain.");
    await page.getByRole("textbox", { name: "Look up an address in the result" }).fill(VISITOR);
    await expect(page.getByText(/^Your share: [\d.,]+ ETH\. Your average balance was [\d.,]+ ROSE\.$/)).toBeVisible();
    const { dataHash, bytes } = await ledgerOf(`/distributors/${ROSE}/epochs/6`);
    const file = await saved(page, () => page.getByRole("button", { name: "Download ledger" }).click());
    expect(file.name).toBe("epoch-6.ledger");
    expect(file.bytes.equals(bytes)).toBe(true);
    expect(computeEpoch(file.bytes).dataHash).toBe(dataHash);
    return page;
  },
  async "brings the steps and the result of a recompute into sight on a phone"() {
    const phone = { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true };
    for (const [path, again] of [[ROSE_6, "Try again"], [`/verify?epoch=${ROSE}/6`, "Recompute"]]) {
      let hasLedger = Promise.withResolvers();
      const page = await open(path, {
        ...phone,
        prepare: async (own) => {
          await own.route(`${API}/v1/ledgers/*`, async (route) => {
            if (await hasLedger.promise) await route.continue();
            else await route.abort();
          });
          await own.addInitScript(() => {
            const { scrollIntoView } = window.Element.prototype;
            window.moves = -1; // the first one is made below
            window.Element.prototype.scrollIntoView = function (options) {
              window.moves += 1;
              scrollIntoView.call(this, options);
            };
          });
        },
      });
      const steps = page.getByRole("listitem").filter({ hasText: "Reading the epoch from the chain" }).locator("..").getByRole("listitem");
      // The button stands at the lower edge of the window, the steps come below it, and the result below them.
      await recompute(page).evaluate((element) => { element.scrollIntoView({ block: "end" }); });
      await expect(steps.first()).not.toBeInViewport();
      await recompute(page).click();
      await expect(steps.first()).toBeInViewport({ ratio: 1 });
      await expect(steps.last()).toBeInViewport({ ratio: 1 });
      hasLedger.resolve(false);
      await expect(page.getByText("We can't load this right now. Your funds aren't affected.")).toBeInViewport({ ratio: 1 });
      page.problems = []; // it logs why
      hasLedger = Promise.withResolvers();
      await page.getByRole("button", { name: again }).click();
      await expect(steps.first()).toBeInViewport({ ratio: 1 });
      // Whoever looks at something else in the meantime is called back only once, when it is over.
      await page.evaluate(() => { window.scrollTo(0, 0); });
      hasLedger.resolve(true);
      await expect(page.getByText("Match", { exact: true }).last()).toBeInViewport({ ratio: 1 });
      await expect(page.getByText("Your browser reached the same root that is stored on chain.")).toBeInViewport({ ratio: 1 });
      const said = await page.locator("[aria-live], [role=alert]").allTextContents();
      expect(said.filter((text) => text.includes("Match"))).toEqual(["Finished: Match"]);
      expect(await page.evaluate(() => window.moves)).toBe(4); // twice for each time
      expect(page.problems).toEqual([]);
      await page.context().close();
    }
    // Nobody has pressed anything on a page that begins by itself, so it stays where it is.
    const page = await open(`${ROSE_6}?recompute=1`, phone);
    await says(page, "Match");
    await expect(page.getByText("Match", { exact: true }).last()).not.toBeInViewport();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    return page;
  },
  async "starts even when somebody presses before the page is ready"() {
    const page = await open(ROSE_6, { waitUntil: "commit" });
    await recompute(page).click();
    await says(page, "Match");
    return page;
  },
  async "starts by itself when the button was pressed without a script"() {
    const page = await open(`${ROSE_6}?recompute=1`);
    await says(page, "Match");
    return page;
  },
  async "finds a changed ledger"() {
    const page = await open(ROSE_6, {
      prepare: (own) => own.route(`${API}/v1/ledgers/*`, async (route) => {
        const response = await route.fetch();
        const body = Buffer.from(await response.body());
        const at = body.lastIndexOf("t,"); // one digit of the last transfer
        const digit = body.indexOf("\n", at) - 1;
        body[digit] = body[digit] === 0x31 ? 0x32 : 0x31;
        await route.fulfill({ response, body });
      }),
    });
    await recompute(page).click();
    await says(page, "No match");
    await expect(page.getByText("Match", { exact: true })).toHaveCount(0);
    const report = await page.getByRole("link", { name: /Report it on GitHub/ }).getAttribute("href");
    const { root } = await get(`/distributors/${ROSE}/epochs/6`);
    for (const part of [ROSE, root]) expect(decodeURIComponent(report)).toContain(part);
    return page;
  },
  async "finds a wrong root on chain"() {
    const { root } = await get(`/distributors/${ROSE}/epochs/6`);
    const other = "ab".repeat(32);
    const page = await open(ROSE_6, {
      prepare: changeChain((request, result) => (request.method === "eth_call" ? result.replace(root.slice(2), other) : result)),
    });
    await recompute(page).click();
    await says(page, "No match");
    await says(page, "Your browser reached a different root. Don't rely on this epoch, and report it.");
    return page;
  },
  async "finds a wrong number of recipients"() {
    const page = await open(ROSE_6, {
      prepare: changeChain((request, result) => {
        if (request.method !== "eth_getTransactionReceipt") return result;
        const [log] = result.logs;
        const word = 2 + 4 * 64; // the fifth value: period from, period to, block from, block to, recipients
        const count = BigInt(`0x${log.data.slice(word, word + 64)}`) + 1n;
        return { ...result, logs: [{ ...log, data: `${log.data.slice(0, word)}${count.toString(16).padStart(64, "0")}${log.data.slice(word + 64)}` }] };
      }),
    });
    await recompute(page).click();
    await says(page, "No match");
    return page;
  },
  async "keeps the page in its place while somebody touches a leaf"() {
    const page = await open(ROSE_6, { hasTouch: true });
    const drawing = page.locator("figure", { has: page.getByRole("slider") });
    const words = drawing.locator("figcaption > p").last();
    const topOfWhatFollows = () => recompute(page).evaluate((button) => button.getBoundingClientRect().top + window.scrollY);
    for (const width of [320, 360, 390, 1280]) {
      await page.setViewportSize({ width, height: 740 });
      await expect(words).toHaveText(/^Each leaf is a payout\./);
      const before = await topOfWhatFollows();
      await drawing.locator("g[transform]").first().tap();
      await expect(words).toHaveText(/^0x\w{4}…\w{4}/);
      expect(await topOfWhatFollows()).toBe(before);
      await drawing.getByRole("img", { name: /^Epoch 6 as a branch / }).tap({ position: { x: 1, y: 1 } });
    }
    return page;
  },
  async "says that a name comes from the issuer"() {
    const page = await open(`/d/${ROSE}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Rose Garden");
    await says(page, "Name set by the issuer");
    await page.goto(`/d/${address("distributor nameless")}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Distributor 0x/);
    await expect(page.getByText("Name set by the issuer")).toHaveCount(0);
    return page;
  },
  async "says that the chain is silent"() {
    const page = await open(ROSE_6, { prepare: (own) => own.route(`${API}/rpc`, (route) => route.abort()) });
    await recompute(page).click();
    await says(page, "Your browser can't reach the chain right now, so there is nothing to compare with.");
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    page.problems = []; // it logs why
    return page;
  },
  async "stops when somebody stops it or leaves"() {
    const page = await open(ROSE_6, {
      prepare: (own) => own.route(`${API}/v1/ledgers/*`, async (route) => {
        await new Promise((done) => setTimeout(done, 3_000));
        await route.continue().catch(() => null);
      }),
    });
    await recompute(page).click();
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByRole("button", { name: "Stop" })).toBeHidden();
    await expect(recompute(page)).toBeFocused();
    await recompute(page).click();
    await page.getByRole("link", { name: "Explore" }).first().click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Explore");
    expect(page.workers()).toHaveLength(0);
    return page;
  },
  async "looks through the payouts"() {
    const page = await open(ROSE_6);
    const table = rows(page, /^Payouts/);
    await expect(table).toHaveCount(26);
    const first = await table.nth(1).innerText();
    await page.getByRole("link", { name: "Next page" }).click();
    await expect(page.getByRole("link", { name: "First page" })).toBeVisible();
    expect(await table.nth(1).innerText()).not.toBe(first);
    const search = page.getByRole("textbox", { name: "Find an address" });
    const said = page.getByRole("search", { name: "Payouts" }).locator("[aria-live=polite]");
    await expect(said).toHaveText("");
    await search.fill(VISITOR);
    await page.getByRole("button", { name: "Search" }).click();
    await expect(table).toHaveCount(2);
    const amount = (await table.nth(1).getByRole("cell").nth(2).innerText()).trim();
    await expect(said).toHaveText(`0x52Fa…91C4 has a payout of ${amount} in this epoch.`);
    await expect(page.getByRole("button", { name: "Search" })).toBeFocused();
    await search.fill("0x12");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(search).toHaveAttribute("aria-invalid", "true");
    await expect(search).toBeFocused(); // and the field itself says what is wrong
    await expect(said).toHaveText("");
    await expect(table).toHaveCount(26);
    await search.fill(`0x${"9".repeat(40)}`);
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page.getByText(/^This address has no payout in this epoch\./)).toBeVisible();
    await expect(said).toHaveText("0x9999…9999 has no payout in this epoch.");
    await page.goBack();
    await expect(search).toHaveValue("0x12");
    await expect(search).not.toBeFocused();
    await page.goForward();
    await expect(said).toHaveText("");
    await page.getByRole("link", { name: "Show all payouts" }).click();
    await expect(table).toHaveCount(26);
    await expect(search).toHaveValue("");
    return page;
  },
  async "brings what is wrong with an address into sight on a phone"() {
    const page = await open(ROSE_6, { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
    const form = page.getByRole("search", { name: "Payouts" });
    await form.getByRole("textbox", { name: "Find an address" }).fill("0x12");
    const press = form.getByRole("button", { name: "Search" });
    // The button stands at the lower edge of the window, and the words would come below it.
    await press.evaluate((element) => { element.scrollIntoView({ block: "end" }); });
    await press.click();
    await expect(form.getByText("An address is 0x and 40 characters, digits or letters from a to f.")).toBeInViewport({ ratio: 1 });
    await expect(form.getByRole("textbox", { name: "Find an address" })).toBeFocused();
    return page;
  },
  async "says when the browser refuses to copy, and shows the text to select"() {
    const page = await open(`/d/${ROSE}`, {
      prepare: (own) => own.addInitScript(() => {
        window.clipboardNow = "refuses";
        const writeText = () => (window.clipboardNow === "works" ? Promise.resolve() : Promise.reject(new Error("not allowed")));
        // On some phones, and without https, there is no such thing.
        Object.defineProperty(window.navigator, "clipboard", { get: () => (window.clipboardNow === "is missing" ? undefined : { writeText }) });
      }),
    });
    const messages = page.getByRole("status").getByText("Your browser didn't allow copying. Select the text and copy it yourself.");
    /** What a press on the text in the message selects. */
    const selected = async (text) => {
      await page.getByRole("status").getByText(text, { exact: true }).click();
      return await page.evaluate(() => window.getSelection().toString());
    };
    const { operators: { publisher } } = await get(`/distributors/${ROSE}`);
    const [funding, chip] = [page.getByRole("button", { name: "Copy funding address" }), page.getByRole("button", { name: /^Copy publisher 0x/ }).first()];
    for (const now of ["refuses", "is missing"]) {
      await page.evaluate((next) => { window.clipboardNow = next; }, now);
      await funding.click();
      expect(await selected(getAddress(ROSE))).toBe(getAddress(ROSE));
      await funding.click(); // the message is about the last press only
      await expect(messages).toHaveCount(1);
      await chip.click();
      expect(await selected(getAddress(publisher))).toBe(getAddress(publisher));
      await expect(messages).toHaveCount(1);
      await expect(page.getByText("Copied", { exact: true })).toHaveCount(0);
    }
    // Code stands in full below its button.
    await page.getByText("View raw policy", { exact: true }).click();
    await page.getByRole("figure").filter({ has: page.getByRole("group", { name: "Policy" }) }).getByRole("button", { name: "Copy" }).click();
    await expect(page.getByRole("status")).toHaveText("Your browser didn't allow copying. Select the text and copy it yourself.");
    await page.evaluate(() => { window.clipboardNow = "works"; });
    await funding.click();
    await expect(page.getByText("Copied", { exact: true })).toHaveCount(1);
    await expect(messages).toHaveCount(0);
    return page;
  },
  async "says what Azara does and doesn't do for the distributors of others"() {
    const page = await open(`/d/${FOXGLOVE}`);
    await expect(page.getByRole("heading", { name: "Uses a custom publisher" })).toBeVisible();
    await expect(page.getByText(/ Not run by Azara\.$/)).toHaveCount(2);
    await page.goto(`/d/${FOXGLOVE}/epochs/1`);
    await expect(page.getByText(/^The attester has confirmed it\. The issuer can still stop the epoch\./)).toBeVisible();
    await says(page, "The attester has confirmed this epoch. Azara has no record of what it checked.");
    await page.getByRole("link", { name: "check it against the chain" }).click();
    await expect(page.getByRole("textbox", { name: "Epoch" })).toHaveValue(`${FOXGLOVE}/1`);
    // Azara had other operators when this one was created, and its issuer has scheduled the new ones.
    await page.goto(`/d/${MEADOW_5}`);
    await expect(page.getByText(/so it gets no new epochs until the change takes effect\./)).toBeVisible();
    await expect(page.getByText(/Until somebody does, the old operators stay\. Azara runs both of the new ones\.$/)).toBeVisible();
    return page;
  },
  async "shows new rules as the current ones once their first period has begun"() {
    const page = await open(`/d/${MEADOW_6}`);
    const current = page.getByRole("region", { name: "Rules", exact: true });
    await expect(page.getByRole("heading", { name: /^New rules took effect .+ UTC\.$/ })).toBeVisible();
    await expect(current).toContainText("addresses split the pool by fixed shares.");
    await page.getByText("See what has changed").click();
    const changes = rows(page, "Rules before the change and now");
    await expect(changes.first().getByRole("columnheader")).toHaveText(["Rule", "Before", "Now"]);
    await expect(changes.nth(1).getByRole("cell")).toHaveText([/Holders of ROSE/, /Fixed list/]);
    await page.goto(`/d/${MEADOW_7}`);
    await expect(page.getByRole("heading", { name: /^New rules apply to the first period that starts after .+ UTC\.$/ })).toBeVisible();
    await expect(current).toContainText("holders of ROSE share the pool");
    return page;
  },
  async "names whoever gets paid, also without JavaScript"() {
    const page = await open(`/d/${SAGE}`, { javaScriptEnabled: false });
    const rules = page.getByRole("region", { name: "Rules", exact: true });
    await rules.getByText("Show recipients").click();
    await expect(rules.getByRole("listitem")).toHaveText([/50%$/, /35%$/, /15%$/]);
    expect(await addressesIn(rules)).toEqual([VISITOR, address("sage a"), address("sage b")]);
    // A list of 500 is text. A thousand buttons would make the page slow.
    await page.goto(`/d/${PRIMROSE}`);
    const { policy: { shares } } = await get(`/distributors/${PRIMROSE}`);
    const largestFirst = shares.toSorted((a, b) => Number(BigInt(b.share) - BigInt(a.share)));
    await rules.getByText("Show recipients").click();
    await expect(rules.getByRole("listitem")).toHaveText(largestFirst.map(({ account }) => new RegExp(`^${getAddress(account)}<?[\\d.]+%$`)));
    await expect(rules.getByRole("listitem").getByRole("button")).toHaveCount(0);
    await page.goto(`/d/${LARKSPUR}`);
    const { policy } = await get(`/distributors/${LARKSPUR}`);
    await expect(rules).toContainText("holders of ROSE share the pool");
    expect(await addressesIn(rules)).toEqual([policy.token]);
    await rules.getByText("Show excluded addresses").click();
    expect(await addressesIn(rules)).toEqual([policy.token, ...policy.exclude]);
    return page;
  },
  async "shows that new rules pay the holders of another token with the same symbol"() {
    const page = await open(`/d/${LARKSPUR}`);
    const { policy, pendingPolicy } = await get(`/distributors/${LARKSPUR}`);
    await page.getByText("See what changes").click();
    const payees = rows(page, "Rules now and after the change").nth(1);
    await expect(payees).toContainText("Changed");
    // Somebody can find an address that looks the same in short.
    await expect(payees.getByRole("cell")).toHaveText([policy.token, pendingPolicy.policy.token].map((token) => new RegExp(`Holders of ROSE.*${getAddress(token)}`)));
    expect(await addressesIn(payees)).toEqual([policy.token, pendingPolicy.policy.token]);
    const [added] = pendingPolicy.policy.exclude.filter((account) => !policy.exclude.includes(account));
    const [removed] = policy.exclude.filter((account) => !pendingPolicy.policy.exclude.includes(account));
    const excluded = rows(page, "Excluded addresses that change");
    await expect(excluded).toHaveCount(3);
    await expect(excluded.nth(1).getByRole("cell")).toHaveText([/Not excluded$/, /Excluded$/]);
    await expect(excluded.nth(2).getByRole("cell")).toHaveText([/Excluded$/, /Not excluded$/]);
    expect([await addressesIn(excluded.nth(1)), await addressesIn(excluded.nth(2))]).toEqual([[added], [removed]]);
    return page;
  },
  async "names the shares that change the most, and all of them"() {
    const page = await open(`/d/${PRIMROSE}`);
    await page.getByText("See what changes").click();
    const most = rows(page, "Shares that change the most");
    await expect(most).toHaveCount(11);
    await expect(most.nth(1).getByRole("rowheader")).toContainText(getAddress(address("primrose 509")));
    await expect(most.nth(1).getByRole("cell").first()).toContainText("Not on the list");
    // The sum of all shares is another one, so nobody keeps the same part.
    await says(page, "500 more addresses differ.");
    await page.getByText("Show all 510 addresses").click();
    const all = rows(page, "All shares that change");
    await expect(all).toHaveCount(511);
    await expect(all.nth(1).getByRole("rowheader")).toHaveText(getAddress(address("primrose 509")));
    return page;
  },
  async "marks the first epoch by new rules for good"() {
    const page = await open(`/d/${LARKSPUR}`);
    // The issuer has stopped the first one, so the next one carries the mark as well.
    const marked = rows(page, "Epochs").filter({ hasText: "First by new rules" });
    await expect(marked.getByRole("link")).toHaveText([/^Epoch\s4$/, /^Epoch\s3$/]);
    await page.goto(`/d/${LARKSPUR}/epochs/4`);
    await says(page, "The rules changed before this epoch. Epoch 2 went by other ones.");
    await page.getByRole("link", { name: "Epoch 2", exact: true }).click();
    await expect(page).toHaveURL(`/d/${LARKSPUR}/epochs/2`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Epoch 2");
    await expect(page.getByText(/^The rules changed before this epoch\./)).toHaveCount(0);
    return page;
  },
  async "names the token of an older epoch, whatever the rules of today say"() {
    const { payees: { token } } = await get(`/distributors/${LARKSPUR}/epochs/2`);
    expect(token.address).not.toBe((await get(`/distributors/${LARKSPUR}`)).recipients.token.address);
    const page = await open(`/d/${LARKSPUR}/epochs/2`);
    const table = rows(page, /^Payouts/);
    await expect(table.first().getByRole("columnheader")).toHaveText(["Recipient", "Average balance", "Amount", "Claim"]);
    await expect(table.nth(1).getByRole("cell").nth(1)).toHaveText(/ROSE$/);
    await page.getByText("Rules of this epoch").click();
    await expect(page.getByText(/holders of ROSE share the pool/)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Copy token/ })).toHaveAttribute("title", getAddress(token.address));
    const [recipient] = await addressesIn(table.nth(1));
    const share = page.getByText(/^Your share: [\d.,]+ ETH\. Your average balance was [\d.,]+ ROSE\.$/);
    for (const path of [null, `/verify?epoch=${LARKSPUR}/2`]) {
      if (path !== null) await page.goto(path);
      await recompute(page).click();
      await says(page, "Match");
      await page.getByRole("textbox", { name: "Look up an address in the result" }).fill(recipient);
      await expect(share).toBeVisible();
    }
    return page;
  },
  async "says what becomes of a period that has joined the next one"() {
    const page = await open(`/d/${MEADOW_9}`);
    const next = page.getByRole("region", { name: "Next epoch", exact: true });
    await expect(next).toContainText("This period ends in");
    await expect(next.getByText(/^The last period ended on .+\. By these rules, nobody would have got a payout, so this period joins the next one\.$/)).toBeVisible();
    await expect(next).toContainText("The next epoch covers 2 periods.");
    await expect(next).not.toContainText("Being prepared");
    await page.goto(`/d/${MEADOW_10}`); // too little when it ended, and enough by now
    await expect(next).toContainText("This period ends in");
    await expect(next).toContainText("If the period ended now, the epoch would pay out 0.003 ETH.");
    await expect(next).not.toContainText("Being prepared");
    await page.goto(`/d/${MEADOW_11}`); // the next one is over as well
    await expect(next).toContainText("Being prepared");
    await expect(next).toContainText("It pays out about 0.003 ETH, unless nobody would get a payout again.");
    await expect(next).toContainText("This usually takes less than half an hour.");
    await expect(next).toContainText("The next epoch covers 2 periods.");
    return page;
  },
  async "warns that new rules share what the last epoch before them can't pay out"() {
    const page = await open(`/d/${LARKSPUR}`); // takes effect in some days
    const text = (words) => page.getByText(words).filter({ visible: true });
    await expect(text(/ If more funds are waiting than the last epoch before them can pay out, the new rules share the rest\. /)).toHaveCount(1);
    await page.goto(`/d/${MEADOW_7}`); // is due, but the period is still an old one
    await expect(text(/ If more funds are waiting than the last epoch before them can pay out, the new rules share the rest\. /)).toHaveCount(1);
    await page.goto(`/d/${MEADOW_6}`); // count already
    await expect(text(/ If more funds were waiting than the last epoch before them could pay out, the new rules share the rest\. /)).toHaveCount(1);
    return page;
  },
  async "explains the payouts of holders, and what became of a stopped epoch"() {
    const page = await open(ROSE_6);
    const guide = page.getByRole("main").getByRole("link", { name: "How shares are calculated", exact: true });
    await expect(page.getByText(/^[\d,]+ payouts, the largest first\. The pool is split in proportion to the average balances\. How shares are calculated$/)).toBeVisible();
    await guide.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("How shares are calculated");
    await page.goto(`/d/${SAGE}/epochs/1`); // its table shows the fixed shares
    await says(page, "3 payouts, the largest first.");
    await expect(guide).toHaveCount(0);
    await page.goto(`/d/${LARKSPUR}/epochs/3`);
    await says(page, "The epoch was stopped before claims opened, and its funds went back to the pool.");
    return page;
  },
  async "saves every payout as a table"() {
    const page = await open(ROSE_6);
    const { name, bytes } = await saved(page, () => page.getByRole("button", { name: "Download CSV" }).click());
    expect(name).toBe(`azara-${ROSE.slice(0, 10)}-epoch-6.csv`);
    const lines = bytes.toString().trimEnd().split("\r\n");
    const { recipients, total } = await get(`/distributors/${ROSE}/epochs/6`);
    expect(lines).toHaveLength(recipients + 1);
    expect(String(lines.slice(1).reduce((sum, line) => sum + BigInt(line.split(",")[2]), 0n))).toBe(total);
    const missing = await fetch(`${SITE_URL}/d/${FOXGLOVE}/epochs/1/payouts.csv`);
    expect([missing.status, await missing.text()]).toEqual([404, "Azara doesn't have the ledger of this epoch.\n"]);
    return page;
  },
  async "verifies a link, and an address with a number"() {
    const page = await open("/verify");
    const field = page.getByRole("textbox", { name: "Epoch" });
    await page.getByRole("button", { name: "Recompute" }).click();
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await field.fill(`${SITE_URL}${ROSE_6}`);
    await page.getByRole("button", { name: "Recompute" }).click();
    await says(page, "Match");
    await field.fill(`${SAGE} 40`);
    await page.getByRole("button", { name: "Recompute" }).click();
    await expect(page.getByRole("link", { name: /^Epoch 40 of 0x/ })).toBeVisible();
    await says(page, "Match");
    // The payouts of this one follow from its ledger too, but nobody will ever get them.
    await field.fill(`${ROSE} 5`);
    await page.getByRole("button", { name: "Recompute" }).click();
    await says(page, "This epoch was cancelled, so nobody can claim from it.");
    await says(page, "Match");
    await field.fill(`${ROSE} 99`);
    await page.getByRole("button", { name: "Recompute" }).click();
    await says(page, "Not found");
    return page;
  },
  async "keeps the epoch that somebody verifies in the link"() {
    const page = await open("/verify");
    const field = page.getByRole("textbox", { name: "Epoch" });
    const link = `/verify?epoch=${ROSE}/6`;
    const length = await page.evaluate(() => window.history.length);
    const asked = [];
    page.on("request", (request) => asked.push(request.url()));
    await field.fill(`${SITE_URL}${ROSE_6}?account=${VISITOR}#payouts`);
    await page.getByRole("button", { name: "Recompute" }).click();
    await expect(page).toHaveURL(link);
    await says(page, "Match");
    expect(asked.filter((url) => url.includes("/verify"))).toEqual([]);
    expect(await page.evaluate(() => window.history.length)).toBe(length);
    await page.reload();
    await expect(field).toHaveValue(`${ROSE}/6`);
    // It waits for the button, like after every link.
    await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
    await page.getByRole("button", { name: "Recompute" }).click();
    await page.getByRole("link", { name: /^Epoch 6 of 0x/ }).click();
    await expect(page).toHaveURL(ROSE_6);
    await page.goBack();
    await expect(field).toHaveValue(`${ROSE}/6`);
    // What names no epoch changes nothing.
    await field.fill("epoch 6");
    await page.getByRole("button", { name: "Recompute" }).click();
    await says(page, "There is no address in this. Paste the link of an epoch, or an address and the number of the epoch.");
    await expect(page).toHaveURL(link);
    return page;
  },
  async "verifies a file that never leaves the browser"() {
    const page = await open("/verify");
    const sent = [];
    page.on("request", (request) => sent.push(`${request.method()} ${request.url()} ${request.postData() ?? ""}`));
    const { bytes } = await ledgerOf(`/distributors/${ROSE}/epochs/6`);
    const choose = (buffer, name = "epoch.ledger") => page.getByLabel(/Ledger file/).setInputFiles({ name, mimeType: "text/plain", buffer });
    await choose(bytes);
    await page.getByRole("button", { name: "Recompute" }).click();
    await says(page, "Match");
    await expect(page).toHaveURL("/verify");
    const opening = bytes.toString().split("\n").find((line) => line.startsWith("o,")) ?? "";
    expect(opening).not.toBe("");
    expect(sent.filter((line) => line.includes(opening) || line.includes("/ledgers/"))).toEqual([]);
    // The file of another epoch than the one in the field.
    await page.getByRole("textbox", { name: "Epoch" }).fill(`${ROSE} 7`);
    await page.getByRole("button", { name: "Recompute" }).click();
    await says(page, "No match");
    await page.getByRole("textbox", { name: "Epoch" }).fill("");
    await choose(Buffer.from("name,amount\nanna,3\n"), "salaries.csv");
    await page.getByRole("button", { name: "Recompute" }).click();
    await says(page, "This file isn't a ledger.");
    // A ledger of an epoch that isn't on this chain.
    const header = readLedgerHeader(bytes);
    const own = writeLedger({ ...header, epochId: 98n, exclude: [], opening: [{ account: VISITOR, balance: 5n }], transfers: [] });
    await choose(Buffer.from(own));
    await page.getByRole("button", { name: "Recompute" }).click();
    await says(page, "Computed");
    // Nobody compared its hash with anything.
    await expect(page.getByRole("listitem").filter({ hasText: /^Matching its hash$/ })).toBeVisible();
    // One that claims a time beyond every calendar.
    const never = String(2n ** 255n);
    await choose(Buffer.from(bytes.toString().replace(/^(period,\d+),\d+$/m, `$1,${never}`)));
    await page.getByRole("button", { name: "Recompute" }).click();
    await says(page, "No match");
    await page.getByText("Everything that was compared").click();
    await expect(rows(page, "Values on chain and in this browser").filter({ hasText: "Period end" })).toContainText(never);
    return page;
  },
  async "loads little JavaScript, and nothing jumps"() {
    for (const path of ["/explore", `/d/${ROSE}`, `/d/${FERN}`, ROSE_6, "/verify"]) {
      const page = await open(path, { viewport: { width: 390, height: 844 } });
      await page.waitForLoadState("networkidle");
      const { kilobytes, shift } = await page.evaluate(async () => {
        const scripts = performance.getEntriesByType("resource").filter(({ name }) => new URL(name).pathname.endsWith(".js"));
        const shifts = await new Promise((done) => {
          new PerformanceObserver((list) => done(list.getEntries())).observe({ type: "layout-shift", buffered: true });
          setTimeout(done, 500, []);
        });
        return {
          kilobytes: scripts.reduce((sum, { encodedBodySize }) => sum + encodedBodySize, 0) / 1_000,
          shift: shifts.reduce((sum, { value }) => sum + value, 0),
        };
      });
      console.log(`      ${path}: ${kilobytes.toFixed(0)} KB of JavaScript, layout shift ${shift.toFixed(3)}`);
      expect(kilobytes).toBeLessThan(180);
      expect(shift).toBeLessThan(0.02);
      expect(page.problems).toEqual([]);
      await page.context().close();
    }
    return await open("/explore");
  },
  async "offers the issuer's splitter beside the funding address, and nobody else's"() {
    const { splitters: [own, later] } = await get(`/distributors/${FERN}`);
    const page = await open(`/d/${FERN}`);
    const head = page.getByRole("main").locator("header");
    const others = "Other tokens are never paid out, and";
    await says(head, "All WETH sent here goes to the recipients. To share only 12.5%, send it to the splitter instead:");
    await says(head, `Send only WETH on Robinhood Chain Testnet to these two addresses. ${others} WETH can't be taken back.`);
    const chips = head.getByRole("button", { name: /^Copy splitter/ });
    await expect(chips).toHaveCount(1);
    await expect(chips).toHaveAttribute("title", getAddress(own.address));
    await expect(head.locator(`[title="${getAddress(later.address)}"]`)).toHaveCount(0);
    await page.goto(`/d/${ROSE}`);
    await says(head, `Fund this address only with ETH on Robinhood Chain Testnet. ${others} ETH can't be taken back.`);
    await expect(head.getByText(/splitter/)).toHaveCount(0);
    return page;
  },
  async "releases a splitter, once"() {
    const page = await open(`/d/${FERN}`, { hasWallet: true });
    const [{ totalReceived }] = (await get(`/distributors/${FERN}`)).splitters;
    const table = rows(page, "Splitters");
    await table.nth(1).getByRole("button", { name: /^Release/ }).click();
    await connect(page);
    await table.nth(1).getByRole("button", { name: /^Release/ }).click();
    await expect(page.getByRole("status").last()).toContainText("Released the funds");
    // Not the one that came with the distributor. Anybody can have made it.
    await expect(rows(page, "Splitters created later")).toHaveCount(2);
    await expect(table.nth(1)).toContainText(weth((BigInt(totalReceived) * 11n) / 10n), SHOWN);
    await table.nth(1).getByRole("button", { name: /^Release/ }).click();
    await says(page, "There is nothing to release right now.");
    // The asset can freeze the address of a distributor.
    await page.route(`${API}/rpc`, refuseTransfers);
    await table.nth(1).getByRole("button", { name: /^Release/ }).click();
    await says(page, "This distributor can't receive WETH right now. Its share waits in the splitter.");
    return page;
  },
  async "sends the rest to the beneficiary, once"() {
    const { splitters: [{ beneficiary, totalReceived, totalShared }] } = await get(`/distributors/${FERN}`);
    const rest = BigInt(totalReceived) - BigInt(totalShared);
    let asked = 0;
    const mayAnswer = Promise.withResolvers();
    const page = await open(`/d/${FERN}`, {
      hasWallet: true,
      prepare: (opened) => opened.route(`${API}/rpc`, async (route) => {
        asked += 1;
        await mayAnswer.promise;
        await route.continue();
      }),
    });
    await page.waitForLoadState("networkidle");
    // The chain is there for whoever comes to the table, and not for every visitor.
    expect(asked).toBe(0);
    const row = rows(page, "Splitters").nth(1);
    const waiting = row.getByText(/ to send$/);
    await row.scrollIntoViewIfNeeded();
    await expect.poll(() => asked).toBeGreaterThan(0);
    await expect(waiting).toBeHidden();
    const { height } = await row.boundingBox();
    mayAnswer.resolve();
    await expect(waiting).toHaveText(`${weth(rest)} to send`, SHOWN);
    await expect(waiting).toBeVisible();
    expect((await row.boundingBox()).height).toBe(height);
    const send = row.getByRole("button", { name: /^Send the rest of splitter 0x\w{4}…\w{4} to its beneficiary$/ });
    await send.click();
    await connect(page);
    const before = await balanceOf(beneficiary);
    await send.click();
    await expect(page.getByRole("status").last()).toContainText("Sent the rest");
    await expect(waiting).toHaveText("0 WETH to send", SHOWN);
    expect((await balanceOf(beneficiary)) - before).toBe(rest);
    await send.click();
    await says(page, "Nothing waits for the beneficiary right now. New funds have to be released first.");
    await page.route(`${API}/rpc`, refuseTransfers);
    await send.click();
    await says(page, "The beneficiary can't receive WETH right now. The rest waits in the splitter.");
    return page;
  },
  async "shows what somebody else has released a moment ago"() {
    // The page asks for this file before it refreshes itself. Without an answer it stays as it is.
    const page = await open(`/d/${FERN}`, { hasWallet: true, prepare: (opened) => opened.route("**/mark.svg", (route) => route.abort()) });
    const { address: splitter, totalReceived } = (await get(`/distributors/${FERN}`)).splitters.at(-1);
    const row = rows(page, "Splitters created later").nth(1);
    const release = row.getByRole("button", { name: /^Release/ });
    await release.click();
    await connect(page);
    await expect(row.getByText(/ to send$/)).toBeVisible();
    await rpc("eth_sendTransaction", { from: address("somebody else"), to: splitter, data: selectorOf("release()") });
    await release.click();
    await says(page, "There is nothing to release right now.");
    await expect(row).toContainText(weth((BigInt(totalReceived) * 11n) / 10n), SHOWN);
    return page;
  },
};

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
  // An open page keeps asking for news, also after its flow has failed.
  for (const context of browser.contexts()) {
    for (const page of context.pages()) await page.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  }
}
await browser.close();
process.exit(failed === 0 ? 0 : 1);
