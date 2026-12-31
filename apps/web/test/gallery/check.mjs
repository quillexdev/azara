// Only for checks on the workbench: uses the components of the gallery in a real browser, with a
// wallet, with the keyboard and in both themes. Run it with `pnpm --filter @azara/web run check:browser`.
import { readFile } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { getAddress } from "viem";

const { SITE_URL, SCENARIO, WALLET_SCRIPT } = process.env;
const ACCOUNT = "0x52fa8a7bd1c4e0f1a2b3c4d5e6f708192a3b91c4";
const ON_ANOTHER_NETWORK = { fixtureChain: "0x1" };
const wallet = await readFile(WALLET_SCRIPT, "utf8");
const API = `http://localhost:${/FIXTURE_PORT = (\d+)/.exec(wallet)?.[1]}`;
const browser = await chromium.launch();

/** Opens the gallery in a fresh browser. `storage` is what the test wallet reads its behaviour from. */
async function open({ storage = {}, hasWallet = true, ...options } = {}) {
  await fetch(`${API}/reset`, { method: "POST" }); // another flow may have claimed the same payout
  const context = await browser.newContext({ baseURL: SITE_URL, viewport: { width: 1280, height: 900 }, ...options });
  context.setDefaultTimeout(10_000);
  await context.addInitScript((entries) => {
    for (const [name, value] of Object.entries(entries)) if (localStorage.getItem(name) === null) localStorage.setItem(name, value);
  }, storage);
  // The browser is silent about some of them.
  await context.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", ({ effectiveDirective, blockedURI }) => {
      console.error(`${effectiveDirective} blocks ${blockedURI}`);
    });
  });
  if (hasWallet) await context.addInitScript({ content: wallet });
  const page = await context.newPage();
  page.problems = [];
  page.on("pageerror", (error) => page.problems.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) page.problems.push(message.text());
  });
  await page.goto("/gallery");
  return page;
}

async function connect(page) {
  await page.getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("dialog", { name: "Connect a wallet" }).getByRole("button", { name: "Fixture Wallet" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
}

const claim = (page) => page.getByRole("button", { name: "Claim 1 payout", exact: true }).last();
/** Where the toasts appear. A loading skeleton in the gallery is a status too. */
const toasts = (page) => page.getByRole("status").last();
const says = (page, text) => expect(page.getByText(text, { exact: true }).last()).toBeVisible();

const live = {
  async "loads no wallet code until somebody asks for it"() {
    const page = await open();
    const before = await page.evaluate(() => performance.getEntriesByType("resource").length);
    await page.getByRole("button", { name: "Connect wallet" }).click();
    await expect(page.getByRole("dialog").getByRole("button", { name: "Fixture Wallet" })).toBeVisible();
    expect(await page.evaluate(() => performance.getEntriesByType("resource").length)).toBeGreaterThan(before);
    return page;
  },
  async "stays where it is while nobody does anything"() {
    const page = await open(); // it shows transactions that have failed from the start
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    return page;
  },
  async "explains what to do without a wallet"() {
    const page = await open({ hasWallet: false });
    await page.getByRole("button", { name: "Connect wallet" }).click();
    await says(page, "No wallet found.");
    return page;
  },
  async "connects, remembers the wallet, and forgets it"() {
    const page = await open();
    await connect(page);
    const button = page.getByRole("banner").getByRole("button", { name: /0x52Fa…91C4/ });
    await expect(button).toBeVisible();
    await page.reload();
    await button.click();
    await says(page.getByRole("dialog", { name: "Your wallet" }), getAddress(ACCOUNT));
    await page.getByRole("button", { name: "Disconnect" }).last().click();
    await expect(page.getByRole("button", { name: "Connect wallet" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Connect wallet" })).toBeVisible();
    return page;
  },
  async "claims a payout, with a toast and a link to the explorer"() {
    const page = await open();
    await connect(page);
    await claim(page).click();
    await expect(toasts(page)).toContainText("Claimed 1 payout");
    await expect(toasts(page).getByRole("link", { name: /View transaction/ })).toHaveAttribute("href", /\/tx\/0x[0-9a-f]{64}$/);
    return page;
  },
  async "says that a wallet is needed"() {
    const page = await open();
    await claim(page).click();
    await says(page, "Connect a wallet to continue.");
    return page;
  },
  async "says that the person declined"() {
    const page = await open();
    await connect(page);
    await page.evaluate(() => localStorage.setItem("fixtureDecline", "1"));
    await claim(page).click();
    await expect(page.getByText("You declined the request. Nothing was sent.")).toHaveCount(2); // the gallery shows it once
    return page;
  },
  async "offers to switch the network, and goes on from there"() {
    const page = await open({ storage: ON_ANOTHER_NETWORK });
    await connect(page);
    await expect(page.getByRole("button", { name: "Wrong network" })).toBeVisible();
    await claim(page).click();
    await expect(page.getByText("Switch to Robinhood Chain Testnet to continue.")).toHaveCount(2);
    await page.getByRole("button", { name: "Switch network" }).last().click();
    await expect(page.getByRole("banner").getByRole("button", { name: /0x52Fa…91C4/ })).toBeVisible();
    await claim(page).click();
    await expect(toasts(page)).toContainText("Claimed 1 payout");
    return page;
  },
  async "puts a contract error into words before the wallet opens"() {
    const page = await open();
    await connect(page);
    await page.getByRole("button", { name: "Claim it again" }).click();
    await says(page, "This payout was already claimed.");
    return page;
  },
  async "skips to the content, and keeps the focus in a dialog"() {
    const page = await open();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main")).toBeFocused();
    const opener = page.getByRole("button", { name: "Open the dialog" });
    await opener.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Stop this epoch" });
    await expect(dialog).toBeVisible();
    for (let press = 0; press < 5; press++) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement?.closest("dialog") !== null)).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    return page;
  },
  async "reads the leaves of a branch with the keyboard"() {
    const page = await open();
    const slider = page.getByRole("slider", { name: "Payouts, largest first" }).first();
    await slider.focus();
    const first = await slider.getAttribute("aria-valuetext");
    await page.keyboard.press("ArrowRight");
    await expect(slider).not.toHaveAttribute("aria-valuetext", first);
    await expect(slider).toHaveAttribute("aria-valuetext", /^0x\w{4}…\w{4}, [\d.,]+ ETH, (claimed|ready to claim)$/);
    return page;
  },
  async "keeps a chosen theme without a flash"() {
    const page = await open({ colorScheme: "light" });
    await page.getByRole("radio", { name: "Dark" }).check({ force: true });
    const colour = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
    expect(await colour()).toBe("rgb(12, 23, 18)");
    expect(await (await page.request.get("/gallery")).text()).toMatch(/<html[^>]* data-theme="dark"/);
    await page.reload();
    expect(await colour()).toBe("rgb(12, 23, 18)");
    await page.getByRole("radio", { name: "System" }).check({ force: true });
    expect(await colour()).toBe("rgb(242, 246, 243)");
    return page;
  },
  async "answers 404 and 500 with a page of the site"() {
    const page = await open();
    for (const [show, status, title] of [["missing", 404, "We couldn't find that page."], ["broken", 500, "Something went wrong."]]) {
      const response = await page.goto(`/gallery?show=${show}`);
      expect(response.status()).toBe(status);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
      await expect(page.getByRole("contentinfo")).toBeVisible();
    }
    page.problems.length = 0; // the browser logs both, as it should
    return page;
  },
  async "recomputes an epoch in a worker, and draws the result"() {
    const page = await open();
    const figure = page.locator("figure", { has: page.getByRole("slider") }).last();
    const worker = page.waitForEvent("worker");
    await page.getByRole("button", { name: "Recompute", exact: true }).click();
    await worker;
    await expect(figure.getByText("Computed in this browser")).toBeVisible();
    // The fill of a leaf changes once the root has matched, and the outline of the stem with it.
    await expect(figure.locator("path[pathlength]")).toHaveAttribute("stroke-width", "9");
    await page.getByRole("button", { name: "Recompute with a wrong root" }).click();
    await expect(figure.getByText("No match")).toBeVisible();
    return page;
  },
};

const mismatch = {
  async "warns on every page and sends nothing"() {
    const page = await open();
    await expect(page.getByRole("alert").first()).toHaveText("This site's settings don't match its server. Don't send any funds.");
    await expect(page.getByRole("button", { name: "Claim 1 payout" }).last()).toBeDisabled();
    return page;
  },
};

for (const [name, run] of Object.entries({ live, mismatch }[SCENARIO] ?? {})) {
  try {
    const page = await run();
    expect(page.problems).toEqual([]);
    await page.context().close();
    console.log(`ok      ${name}`);
  } catch (error) {
    console.log(`FAILED  ${name}\n${String(error)}`);
    process.exitCode = 1;
  }
}
await browser.close();
