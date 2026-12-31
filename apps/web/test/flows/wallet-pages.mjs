// Only for checks on the workbench: uses /claim, /create and /manage in a real browser, with a test
// wallet that also declines, waits and has no money, against the made-up API and chain.
//
//   pnpm --filter @azara/web run pictures --scenarios live,waiting,mismatch,down --then "node --input-type=module - < ../../apps/web/test/flows/wallet-pages.mjs"
//
// ONLY="stops an epoch,claims" runs the flows whose names contain one of these words. PATIENCE=90 waits up
// to 90 seconds for everything, which helps while others keep the workbench busy. PICTURES=/tmp/flows keeps
// a picture of how each flow ends.
import { readFile } from "node:fs/promises";
import { canonicalizePolicy, formatAmount } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { chromium, expect as base } from "@playwright/test";
import { encodeFunctionData, getAddress } from "viem";
import { dateText } from "../../apps/web/lib/format.ts";
import { address, FROZEN, MULTISIG, PENNILESS, REJECTING, TOKENS, UNUSABLE_TOKENS, VISITOR } from "../../apps/web/test/fixture-world.mjs";

const { SITE_URL, SCENARIO, WALLET_SCRIPT, ONLY, PICTURES } = process.env;
const wallet = await readFile(WALLET_SCRIPT, "utf8");
const API = `http://localhost:${/FIXTURE_PORT = (\d+)/.exec(wallet)?.[1]}`;
const browser = await chromium.launch();
const patience = Number(process.env.PATIENCE ?? 20) * 1_000;
const expect = base.configure({ timeout: patience });

const [WETH, USDG, ROSE, FERN] = TOKENS;
const ROSE_GARDEN = address("distributor Rose Garden");
const FERN_EXCHANGE = address("distributor The Fern and Bracken Exchange Fee Return");
const JUNIPER = address("distributor Juniper");
const THISTLE = address("distributor Thistle");
const OXALIS = address("distributor Oxalis");
const FOXGLOVE = address("distributor Foxglove");
const YARROW = address("distributor Yarrow");
const [MEADOW_3, MEADOW_4, MEADOW_6, MEADOW_8, MEADOW_9, MEADOW_10, MEADOW_11] =
  [3, 4, 6, 8, 9, 10, 11].map((number) => address(`distributor Meadow ${number}`));
const DECLINED = "You declined the request. Nothing was sent.";
/** Long enough to see that the page waits, and to load it again in the meantime. */
const SLOW_MS = "6000";

const get = async (path) => await (await fetch(`${API}/v1${path}`)).json();
const payoutsOf = async (account, status) => (await get(`/accounts/${account}/payouts?limit=100&status=${status}`)).items;

/** Somebody else sends a transaction to a distributor, from outside of the browser. */
async function sendAs(from, distributor, functionName, args = []) {
  const transaction = { from, to: distributor, data: encodeFunctionData({ abi: distributorAbi, functionName, args }) };
  const response = await fetch(`${API}/rpc`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendTransaction", params: [transaction] }) });
  const { result, error } = await response.json();
  if (error !== undefined) throw new Error(`${functionName} failed: ${error.message}`);
  return result;
}

/** Claims a payout of the visitor before the page can do it. */
const claimFirst = ({ distributor, epochId, amount, proof }) =>
  sendAs(address("a rival"), distributor, "claim", [BigInt(epochId), VISITOR, BigInt(amount), proof]);

/** Opens a page in a fresh browser. `storage` is what the test wallet reads its behaviour from. */
async function open(path, { storage = {}, hasWallet = true, prepare, ...options } = {}) {
  const context = await browser.newContext({ baseURL: SITE_URL, viewport: { width: 1280, height: 900 }, ...options });
  context.setDefaultTimeout(patience);
  context.setDefaultNavigationTimeout(3 * patience);
  await context.addInitScript((entries) => {
    for (const [name, value] of Object.entries(entries)) if (sessionStorage.getItem(`set ${name}`) === null) {
      localStorage.setItem(name, value);
      sessionStorage.setItem(`set ${name}`, "1"); // a reload keeps what the flow has changed since then
    }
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
  await prepare?.(page);
  await page.goto(path);
  return page;
}

async function connect(page) {
  await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
  await page.getByRole("dialog", { name: "Connect a wallet" }).getByRole("button", { name: "Fixture Wallet" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
}

const set = (page, name, value) => page.evaluate(([key, entry]) => localStorage.setItem(key, entry), [name, value]);
const unset = (page, name) => page.evaluate((key) => localStorage.removeItem(key), name);
const main = (page) => page.getByRole("main");
const button = (page, name) => main(page).getByRole("button", { name, exact: typeof name === "string" });
const field = (page, name) => page.getByRole("textbox", { name, exact: true });
const says = (page, text) => expect(page.getByText(text, { exact: typeof text === "string" }).first()).toBeVisible();
/** Two buttons that belong together stand side by side, and why the first one doesn't work stands below both. */
async function areInOneRow(page, first, second, reason) {
  const [left, right, text] = await Promise.all([button(page, first), button(page, second), page.getByText(reason, { exact: true })].map((element) => element.boundingBox()));
  expect(Math.abs(right.y - left.y)).toBeLessThan(2);
  expect(right.x).toBeGreaterThan(left.x + left.width);
  expect(text.y).toBeGreaterThanOrEqual(left.y + left.height);
  expect(Math.abs(text.x - left.x)).toBeLessThan(2);
}
const heading = (page, name) => main(page).getByRole("heading", { name, exact: true });
const toast = (page, text) => expect(page.getByRole("status").filter({ hasText: text })).toBeVisible();
const section = (page, title) => page.locator("section").filter({ has: page.getByRole("heading", { name: title, exact: true }) }).last();
const rows = (page, caption) => page.getByRole("table", { name: caption, exact: true }).getByRole("row").filter({ has: page.getByRole("cell") });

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

/** Answers for some requests what `change` returns, until that is null. */
const changeAnswers = (pattern, change) => (page) => page.route(pattern, async (route) => {
  const answer = await change(route);
  if (answer === null) await route.continue();
  else await route.fulfill({ status: answer.status ?? 200, json: answer.json, headers: { "access-control-allow-origin": "*", ...answer.headers } });
});
const refusal = (status, code) => ({ status, json: { error: { code, message: "made up", requestId: "req_flow" } } });

/** The network charges one wei for a unit of gas. */
const makeGasCheap = (page) => page.route(`${API}/rpc`, async (route) => {
  const response = await route.fetch();
  const [asked, answers] = [route.request().postDataJSON(), await response.json()];
  const change = ({ method }, answer) => {
    if (method === "eth_gasPrice") return { ...answer, result: "0x1" };
    if (method === "eth_getBlockByNumber") return { ...answer, result: { ...answer.result, baseFeePerGas: "0x1" } };
    return method === "eth_maxPriorityFeePerGas" ? { ...answer, result: "0x0" } : answer;
  };
  await route.fulfill({ response, json: Array.isArray(asked) ? asked.map((call, index) => change(call, answers[index])) : change(asked, answers) });
});

/** Counts how far the page jumps while it loads, and notes whether these words ever stood there. */
const watchLoading = (words) => (page) => page.addInitScript((text) => {
  window.jumps = 0;
  window.wasThere = false;
  new window.PerformanceObserver((list) => {
    for (const { value } of list.getEntries()) window.jumps += value;
  }).observe({ type: "layout-shift", buffered: true });
  new window.MutationObserver(() => {
    window.wasThere ||= [...document.querySelectorAll("main p")].some((words) => words.textContent === text && words.checkVisibility({ visibilityProperty: true }));
  }).observe(document, { attributes: true, childList: true, characterData: true, subtree: true });
}, words);

/** A phone in a bad place: 400 ms until an answer begins, and 50 KB in a second. */
async function slowDown(page) {
  const session = await page.context().newCDPSession(page);
  await session.send("Network.emulateNetworkConditions", { offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 50_000 });
}

/** On how many lines a text stands. */
const linesOf = (locator) => locator.evaluate((element) => {
  const range = document.createRange();
  range.selectNodeContents(element);
  return new Set([...range.getClientRects()].map(({ top }) => top)).size;
});

/** The clock of the device is so many minutes ahead, or behind. */
const setClockWrong = (minutes) => (page) => page.addInitScript((ahead) => {
  const Right = Date;
  globalThis.Date = class extends Right {
    constructor(...parts) { super(...(parts.length === 0 ? [Right.now() + ahead] : parts)); }
    static now() { return Right.now() + ahead; }
  };
}, minutes * 60_000);

// ------------------------------------------------------- /claim

const claimAll = (page) => button(page, /^Claim all/);

const claims = {
  async "claims everything with one click, and still knows it after a reload"() {
    const due = await payoutsOf(VISITOR, "claimable");
    const page = await open("/claim");
    await connect(page);
    await expect(claimAll(page)).toHaveText(`Claim all ${due.length} payouts`);
    await expect(section(page, "Ready to claim").getByRole("definition").filter({ hasText: /^Your wallet$/ })).toBeVisible();
    await expect(section(page, "Ready to claim").getByRole("definition").filter({ hasText: /^About [\d.]+ ETH$/ })).toBeVisible();
    await claimAll(page).click();
    await toast(page, `Claimed ${due.length} payouts`);
    await says(page, /^Nothing to claim right now\./);
    await expect(main(page).getByText("Confirmed")).toBeVisible();
    // The button is gone, and whoever can't see that goes on from here.
    await expect(heading(page, "Ready to claim")).toBeFocused();
    await page.reload();
    await says(page, /^Nothing to claim right now\./);
    expect(await payoutsOf(VISITOR, "claimable")).toEqual([]);
    return page;
  },
  async "claims for somebody else, who gets the money"() {
    const account = address("nameless a");
    const page = await open("/claim");
    await field(page, "Address").fill("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD");
    await button(page, "Show payouts").click();
    await says(page, "This address has a typo. Copy it again.");
    await expect(field(page, "Address")).toBeFocused();
    await field(page, "Address").fill(account);
    await button(page, "Show payouts").click();
    await expect(page).toHaveURL(`/claim?address=${account}`);
    await expect(section(page, "Ready to claim").getByRole("button", { name: "Connect wallet" })).toBeVisible();
    await connect(page);
    await says(page, `You pay the gas. The funds go to ${getAddress(account)}.`);
    await claimAll(page).click();
    await toast(page, "Claimed 1 payout");
    const [{ claim }] = await payoutsOf(account, "claimed");
    expect(claim.sentTo).toBe(account);
    await button(page, "Show my payouts").click();
    await expect(page).toHaveURL("/claim");
    await expect(field(page, "Address")).toHaveValue(getAddress(VISITOR));
    return page;
  },
  async "shows that the next page is on its way, also when the wallet dialog has closed"() {
    const page = await open(`/claim?address=${address("nameless a")}`);
    await connect(page);
    const network = await slowNetwork(page);
    const line = page.locator("body > .on-its-way");
    network.hold();
    await button(page, "Show my payouts").click();
    await expect(button(page, "Show my payouts")).toHaveAttribute("aria-busy", "true");
    network.release();
    await expect(page).toHaveURL("/claim");
    await expect(button(page, "Show my payouts")).toHaveCount(0);
    network.hold();
    await page.getByRole("banner").getByRole("button", { name: /0x/ }).click();
    await page.getByRole("dialog", { name: "Your wallet" }).getByRole("link", { name: "Your distributors" }).click({ noWaitAfter: true });
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(line).toBeVisible();
    network.release();
    await expect(page).toHaveURL("/manage");
    await expect(line).toHaveCount(0);
    return page;
  },
  async "takes two transactions for more than 40 claims"() {
    const account = address("bramble a");
    const due = await payoutsOf(account, "claimable");
    expect(due.length).toBeGreaterThan(40);
    const page = await open(`/claim?address=${account}`);
    await connect(page);
    await says(page, "This takes 2 transactions.");
    await button(page, `Show all ${due.length} payouts`).click();
    await expect(rows(page, "Ready to claim")).toHaveCount(due.length);
    await claimAll(page).click();
    await toast(page, "Claimed 40 payouts");
    await toast(page, `Claimed ${due.length - 40} payouts`);
    await says(page, /^Nothing to claim right now\./);
    expect(await payoutsOf(account, "claimable")).toEqual([]);
    return page;
  },
  async "claims nothing when the person declines, and works right after that"() {
    const page = await open("/claim");
    await connect(page);
    await set(page, "fixtureDecline", "1");
    await claimAll(page).click();
    await says(page, DECLINED);
    expect((await payoutsOf(VISITOR, "claimable")).length).toBeGreaterThan(0);
    await unset(page, "fixtureDecline");
    await claimAll(page).click();
    await toast(page, /^Claimed \d+ payouts/);
    await expect(page.getByText(DECLINED)).toBeHidden();
    return page;
  },
  async "keeps what it says about a transaction in sight on a phone"() {
    const page = await open("/claim", { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
    await connect(page);
    await set(page, "fixtureDecline", "1");
    // The button stands at the lower edge of the window, and the words would come below it.
    await claimAll(page).evaluate((element) => { element.scrollIntoView({ block: "end" }); });
    await claimAll(page).click();
    await expect(main(page).getByText(DECLINED)).toBeInViewport({ ratio: 1 });
    return page;
  },
  async "says with the sign of an error that the wallet refused to connect"() {
    const page = await open("/claim", { storage: { fixtureDecline: "1" } });
    await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect a wallet" });
    const words = dialog.locator("p[aria-live=polite]");
    await expect(dialog.getByRole("button", { name: "Fixture Wallet" })).toBeVisible();
    await expect(words).toBeEmpty();
    await dialog.getByRole("button", { name: "Fixture Wallet" }).click();
    await expect(words).toHaveText(DECLINED);
    await expect(words.locator("svg")).toBeVisible();
    return page;
  },
  async "says so when the list of wallets doesn't come, and tries again"() {
    let isAway = false;
    const page = await open("/claim", { prepare: (own) => own.route("**/_next/static/**", (route) => (isAway ? route.abort() : route.continue())) });
    await page.waitForLoadState("networkidle");
    isAway = true;
    await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect a wallet" });
    await says(dialog, "We couldn't load the list of wallets.");
    isAway = false;
    await dialog.getByRole("button", { name: "Try again" }).click();
    await dialog.getByRole("button", { name: "Fixture Wallet" }).click();
    await expect(claimAll(page)).toBeVisible();
    return page;
  },
  async "hands out the link of the page when there is no wallet, also when the browser refuses to copy"() {
    const page = await open(`/claim?address=${VISITOR}`, {
      hasWallet: false,
      prepare: (own) => own.addInitScript(() => { Object.defineProperty(window.navigator, "clipboard", { value: undefined }); }),
    });
    await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect a wallet" });
    await dialog.getByRole("button", { name: "Copy link" }).click();
    // Behind the dialog nobody could reach the message.
    await expect(dialog.getByText("Your browser didn't allow copying. Select the text and copy it yourself.")).toBeVisible();
    await dialog.getByText(page.url(), { exact: true }).click();
    expect(await page.evaluate(() => window.getSelection().toString())).toBe(page.url());
    await expect(dialog.getByRole("button", { name: "Copied" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close this message" }).click();
    await expect(page.getByText("Your browser didn't allow copying.")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Copy link" })).toBeVisible();
    return page;
  },
  async "waits for the wallet, then for the network, and says so"() {
    const page = await open("/claim", { storage: { fixtureDelay: SLOW_MS } });
    await connect(page);
    await set(page, "fixtureWait", "1");
    await claimAll(page).click();
    await says(page, "Confirm in your wallet");
    await expect(claimAll(page)).toHaveAttribute("aria-disabled", "true");
    await unset(page, "fixtureWait");
    await expect(main(page).getByText(/^Sending/)).toBeVisible();
    await expect(main(page).getByRole("link", { name: /View transaction/ }).first()).toHaveAttribute("href", /\/tx\/0x[0-9a-f]{64}$/);
    await toast(page, /^Claimed \d+ payouts/);
    return page;
  },
  async "finds out what became of a claim after a reload in the middle"() {
    const page = await open("/claim", { storage: { fixtureDelay: SLOW_MS } });
    await connect(page);
    await claimAll(page).click();
    await expect(main(page).getByText(/^Sending/)).toBeVisible();
    await page.reload();
    await expect(claimAll(page)).toBeVisible();
    // Nobody tells this page about the transaction. It notices by itself that everything is claimed.
    await expect(page.getByText(/^Nothing to claim right now\./)).toBeVisible({ timeout: 40_000 + patience });
    return page;
  },
  async "offers to switch the network, and claims after that"() {
    const page = await open("/claim", { storage: { fixtureChain: "0x1" } });
    await connect(page);
    await says(page, "Switch to Robinhood Chain Testnet to continue.");
    await expect(claimAll(page)).toHaveCount(0);
    await section(page, "Ready to claim").getByRole("button", { name: "Switch network" }).click();
    await claimAll(page).click();
    await toast(page, /^Claimed \d+ payouts/);
    return page;
  },
  async "says how much gas is missing"() {
    const page = await open(`/claim?address=${address("solo")}`, { storage: { fixtureAccount: PENNILESS } });
    await connect(page);
    await claimAll(page).click();
    await says(page, /^You need about [\d.]+ ETH for gas\./);
    return page;
  },
  async "names a limit where gas costs next to nothing"() {
    const page = await open(`/claim?address=${address("solo")}`, { storage: { fixtureAccount: PENNILESS }, prepare: makeGasCheap });
    await expect(section(page, "Ready to claim").getByRole("definition").filter({ hasText: /^Less than 0\.000001 ETH$/ })).toBeVisible();
    await connect(page);
    await claimAll(page).click();
    await says(page, /^You need less than 0\.000001 ETH for gas\./);
    return page;
  },
  async "says that a transaction failed on chain"() {
    let failures = 1;
    const page = await open("/claim", {
      prepare: async (own) => {
        await own.route(`${API}/rpc`, async (route) => {
          const response = await route.fetch();
          const asked = route.request().postDataJSON();
          const answer = await response.json();
          const isReceipt = !Array.isArray(asked) && asked.method === "eth_getTransactionReceipt" && answer.result !== null;
          if (!isReceipt || failures === 0) return await route.fulfill({ response, json: answer });
          failures -= 1;
          return await route.fulfill({ response, json: { ...answer, result: { ...answer.result, status: "0x0", logs: [] } } });
        });
      },
    });
    await connect(page);
    await claimAll(page).click();
    await says(page, /^The transaction failed on chain, so nothing changed\. The network still charged for gas\./);
    return page;
  },
  async "names the claims that somebody else has made in the meantime"() {
    const due = await payoutsOf(VISITOR, "claimable");
    const page = await open("/claim", { storage: { fixtureDelay: SLOW_MS } });
    await connect(page);
    await expect(claimAll(page)).toBeEnabled();
    let isLate = true;
    await page.route("**/v1/accounts/*/payouts*", (route) => (isLate ? route.abort() : route.continue()));
    const hashes = [await claimFirst(due[0])];
    await claimAll(page).click();
    await expect(main(page).getByText(/^Sending/)).toBeVisible();
    hashes.push(await claimFirst(due[1]));
    await toast(page, `Claimed ${due.length - 2} of ${due.length} payouts`);
    await says(page, /^Nothing to claim right now\./);
    const missed = main(page).getByRole("alert");
    await says(missed, "2 payouts didn't go through:");
    await expect(missed.getByRole("listitem").filter({ hasText: "This payout was already claimed." })).toHaveCount(2);
    await expect(missed.getByRole("link")).toHaveCount(0);
    isLate = false;
    for (const hash of hashes) await expect(missed.locator(`a[href$="${hash}"]`)).toHaveText(/^View transaction/);
    return page;
  },
  async "links every claim that somebody else has made, also behind the newest ones"() {
    const due = await payoutsOf(VISITOR, "claimable");
    const page = await open("/claim");
    await connect(page);
    await expect(claimAll(page)).toBeEnabled();
    let isLate = true;
    await page.route("**/v1/accounts/*/payouts*", (route) => (isLate ? route.abort() : route.continue()));
    const hashes = [];
    for (const payout of due) hashes.push(await claimFirst(payout));
    await claimAll(page).click();
    const missed = main(page).getByRole("alert");
    await says(missed, `${due.length} payouts didn't go through:`);
    await expect(missed.getByRole("link")).toHaveCount(0);
    const { height } = await missed.boundingBox();
    const { items: newest } = await get(`/accounts/${VISITOR}/payouts?status=claimed&limit=20`);
    expect(hashes.filter((hash) => !newest.some(({ claim }) => claim.txHash === hash)).length, "claims behind the first page").toBeGreaterThan(0);
    isLate = false;
    for (const hash of hashes) {
      await expect(missed.locator(`a[href$="${hash}"]`)).toHaveText(/^View transaction/);
      await expect(rows(page, "Claimed").locator(`a[href$="${hash}"]`)).toHaveText(/^Claimed \d/);
    }
    expect((await missed.boundingBox()).height, "the height of the list, now with its links").toBe(height);
    return page;
  },
  async "pays a recipient that can't receive ETH at another address"() {
    const receiver = address("another address");
    const page = await open("/claim", { storage: { fixtureAccount: REJECTING } });
    await connect(page);
    await says(page, "The receiving address rejected the transfer. Claim to another address instead.");
    await expect(claimAll(page)).toHaveCount(0);
    await expect(page.getByText(/^Nothing to claim right now\./)).toHaveCount(0);
    await button(page, "Claim to another address").first().click();
    const dialog = page.getByRole("dialog", { name: "Claim to another address" });
    const receiving = dialog.getByRole("textbox", { name: "Receiving address" });
    const send = dialog.getByRole("button", { name: "Claim to this address" });
    for (const [text, problem] of [
      ["", "Enter an address."], [REJECTING, "This is the address that rejected the transfer. Enter another one."],
      [`0x${"0".repeat(40)}`, "This is the zero address. Nobody can use what is sent there."],
    ]) {
      await receiving.fill(text);
      await send.click();
      await says(dialog, problem);
      await expect(receiving).toBeFocused();
    }
    await receiving.fill(receiver);
    await set(page, "fixtureWait", "1");
    await send.click();
    await says(dialog, "Confirm in your wallet");
    // The wallet asks about this address, so nobody can change it meanwhile.
    await expect(receiving).not.toBeEditable();
    await unset(page, "fixtureWait");
    await toast(page, "Claimed 1 payout");
    await expect(dialog).toBeHidden();
    await expect(rows(page, "Claimed").filter({ hasText: "Sent to" })).toHaveCount(1);
    expect((await payoutsOf(REJECTING, "claimed")).some(({ claim }) => claim.sentTo === receiver)).toBe(true);
    return page;
  },
  async "tells somebody else that only the recipient can choose another address"() {
    const page = await open(`/claim?address=${REJECTING}`);
    await connect(page);
    await says(page, /^Only the recipient itself can do that\. Connect 0x\w{4}…\w{4} to choose another address\.$/);
    return page;
  },
  async "says that the payout asset refuses a transfer, before anybody has sent anything"() {
    const due = await payoutsOf(FROZEN, "claimable");
    const page = await open(`/claim?address=${FROZEN}`);
    const refused = rows(page, "Ready to claim").filter({ hasText: "The payout asset refuses this transfer right now. You can try again until claims end." });
    await expect(refused).toHaveCount(due.length);
    await expect(claimAll(page)).toHaveCount(0);
    await expect(main(page).getByText("Nothing was sent.")).toHaveCount(0);
    return page;
  },
  async "refuses an amount that the API got wrong"() {
    const page = await open("/claim", {
      prepare: changeAnswers(`${API}/v1/accounts/**`, async (route) => {
        const json = await (await route.fetch()).json();
        for (const item of json.items) if (item.status === "claimable") item.amount = String(BigInt(item.amount) + 1n);
        return { json };
      }),
    });
    await connect(page);
    await says(page, "This payout doesn't match the epoch. Refresh the page and try again.");
    await expect(claimAll(page)).toHaveCount(0);
    return page;
  },
  async "shows late answers without a jump, and lets people try again after none"() {
    let isDown = true;
    // Without an address in the link, only the browser knows whose payouts to ask for.
    const page = await open("/claim", {
      prepare: changeAnswers(`${API}/v1/accounts/**`, async () => {
        await new Promise((done) => setTimeout(done, 1_500));
        return isDown ? refusal(503, "UPSTREAM_UNAVAILABLE") : null;
      }),
    });
    await connect(page);
    await expect(page.getByText("Loading payouts")).toBeAttached();
    await says(page, "We can't load this right now. Your funds aren't affected.");
    isDown = false;
    await button(page, "Try again").click();
    await expect(page.getByRole("heading", { name: "Ready to claim" })).toBeVisible();
    return page;
  },
  async "says over the whole width that the network doesn't answer"() {
    const page = await open(`/claim?address=${VISITOR}`, { hasWallet: false, prepare: (own) => own.route(`${API}/rpc`, (route) => route.abort()) });
    const problem = main(page).getByRole("alert").filter({ hasText: "We can't reach the network right now. Nothing was sent." });
    await expect(problem).toBeVisible();
    const [own, around] = await problem.evaluate((element) => [element, element.parentElement].map((item) => item.getBoundingClientRect().width));
    expect(own).toBe(around);
    return page;
  },
  async "lines up the columns of all four tables, and nothing sticks out of them"() {
    const page = await open(`/claim?address=${VISITOR}`, { hasWallet: false });
    for (const width of [768, 900, 1024, 1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      const edges = new Map();
      for (const caption of ["Ready to claim", "Coming up", "Claimed", "Expired"]) {
        const table = page.getByRole("table", { name: caption, exact: true });
        await expect(table).toBeVisible();
        edges.set(caption, await table.getByRole("columnheader").evaluateAll((heads) => heads.map((head) => Math.round(head.getBoundingClientRect().left))));
        const tooWide = await table.getByRole("cell").evaluateAll((cells) => cells.filter((cell) => cell.scrollWidth > cell.clientWidth).map((cell) => cell.innerText));
        expect(tooWide, `what sticks out of "${caption}" at ${width} px`).toEqual([]);
      }
      const [first, ...others] = edges.values();
      for (const other of others) expect(other, `the columns at ${width} px: ${JSON.stringify([...edges])}`).toEqual(first);
    }
    return page;
  },
  async "shows the payouts of an address in a link before any script has run"() {
    const page = await open("/claim", { hasWallet: false });
    const html = await page.evaluate(async (path) => (await fetch(path)).text(), `/claim?address=${VISITOR}`);
    const due = await payoutsOf(VISITOR, "claimable");
    expect(html).toContain("Ready to claim");
    for (const { distributor, epochId } of due) expect(html).toContain(`href="/d/${distributor}/epochs/${epochId}"`);
    return page;
  },
  async "greets somebody who is owed nothing"() {
    const page = await open(`/claim?address=${address("a stranger")}`);
    await says(page, "No payouts for this address yet.");
    await says(page, "Payouts appear here when an epoch that includes this address enters review.");
    return page;
  },
};

// ------------------------------------------------------- /create

const next = (page) => button(page, "Continue").click();
const choose = (page, name) => page.getByRole("radio", { name }).check();
const isStep = (page, name) => expect(page.getByRole("heading", { level: 2, name: new RegExp(`^${name} ?, step \\d of 5$`) })).toBeVisible();

async function toRecipients(page, asset = /^ETH\b/) {
  await says(page, "Which asset will recipients get?");
  await choose(page, asset);
  await next(page);
  await says(page, "Who gets paid?");
}

async function toReview(page, { asset, holders = false, splitter = null } = {}) {
  await toRecipients(page, asset);
  if (holders) {
    await choose(page, /^Token holders/);
    await field(page, "Token address").fill(ROSE.address);
    await says(page, "Rose (ROSE), 1,240 transfers in the last 24 hours");
    await page.getByRole("checkbox", { name: /^UniswapV3Pool/ }).check();
  } else {
    await choose(page, /^Fixed list/);
    await field(page, "Recipients and shares").fill(`${address("first")}, 60\n${address("second")}, 40`);
  }
  await next(page);
  await says(page, /^First epoch closes .+, then opens for claims around .+\.$/);
  await next(page);
  await says(page, "Route revenue through a splitter?");
  if (splitter !== null) {
    await says(page, /^You give out the splitter's address .+ It passes a fixed percentage of the ETH it receives on to the recipients\. The rest stays in it for one beneficiary, until anyone sends it there\.$/);
    await choose(page, /^Yes/);
    await field(page, "Share for recipients").fill(splitter.share);
    await field(page, "Beneficiary of the rest").fill(splitter.beneficiary);
    await says(page, "This percentage can never change. Only ETH is shared. Other tokens belong to the beneficiary.");
  }
  await next(page);
  await isStep(page, "Review");
}

async function agree(page) {
  await page.getByRole("checkbox", { name: /payout asset can't be withdrawn/ }).check();
  await page.getByRole("checkbox", { name: /lawful where I operate/ }).check();
}

/** The page after the last step. The creation needs no message of its own, because this heading says it. */
async function isReady(page, options) {
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your distributor is ready", options);
  // Counted at once, because a message would be here by now and leave by itself.
  expect(await page.getByText("Distributor created").count()).toBe(0);
}
const code = (page) => page.getByRole("img", { name: "Funding address as a QR code" });
/** On how many lines the words at the beginning of an element stand. */
const linesOf = (locator) => locator.evaluate(({ firstChild }) => {
  const range = document.createRange();
  range.selectNodeContents(firstChild);
  return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size;
});

const ownedBy = async (owner) => (await get(`/distributors?owner=${owner}&limit=100`)).items.map((item) => item.address);
const newOnes = async (owner, before) => (await ownedBy(owner)).filter((item) => !before.includes(item));

const wizard = {
  async "creates a distributor for the holders of a token, funds it and names it"() {
    const page = await open("/create");
    const before = await ownedBy(VISITOR);
    await connect(page);
    await toReview(page, { holders: true });
    await expect(field(page, "Owner")).toHaveValue(getAddress(VISITOR));
    await says(page, "Nobody can ever change the payout asset, the review period or the claim window.");
    await says(page, "Consider a multisig. Whoever holds this key can stop epochs and schedule changes.");
    await says(page, "This website only connects to wallets in your browser. Check first that your multisig can call cancel(id) on the distributor without it.");
    await field(page, "Owner").fill(MULTISIG);
    await says(page, "This website only connects to wallets in your browser. Check first that this owner can call cancel(id) on the distributor without it.");
    await expect(page.getByText("Consider a multisig.")).toHaveCount(0);
    await field(page, "Owner").fill(VISITOR);
    await agree(page);
    await button(page, "Create distributor").click();
    await isReady(page);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    const [created, ...others] = await newOnes(VISITOR, before);
    expect(others).toEqual([]);
    await says(page, getAddress(created));
    // A request with the network in it needs 33 squares a side, and there is a border of 4.
    await expect(code(page)).toHaveAttribute("viewBox", "-4 -4 41 41");

    // The contract got the hash of exactly these rules.
    const { policy, policyHash, startAt, reviewPeriod, claimWindow } = await get(`/distributors/${created}`);
    const burn = "0x000000000000000000000000000000000000dead";
    expect(policy).toMatchObject({
      mode: "holders-twab", token: ROSE.address, periodSeconds: "604800", exclude: [address("rose pool"), burn].sort(), minPool: "10000000000000000",
      minAmount: "1000000000000",
    });
    expect(await (await fetch(`${API}/v1/policies/${policyHash}`)).text()).toBe(canonicalizePolicy(policy));
    expect([startAt % 86_400, startAt > Date.now() / 1_000, reviewPeriod, claimWindow]).toEqual([0, true, 300, 86_400]);
    await says(page, "After each period, look at its epoch during the review period. You are the last one who can stop it, and Azara sends no messages.");
    await says(page, `The first period ends on ${dateText(startAt + 7 * 86_400)}.`);

    await field(page, "Amount").fill("0.3");
    await button(page, "Send first funds").click();
    await says(page, "This wallet holds less than the 0.3 ETH you want to send.");
    await field(page, "Amount").fill("0.1");
    await button(page, "Send first funds").click();
    await toast(page, "Sent 0.1 ETH");
    await says(page, "Try a small amount first. This wallet holds 0.15 ETH.");
    await field(page, "Name").fill("  Made in  a flow ");
    await button(page, "Save profile").click();
    await toast(page, "Profile saved");
    expect((await get(`/distributors/${created}`)).profile.name).toBe("Made in a flow");
    await main(page).getByRole("link", { name: "Open the public page" }).click();
    await expect(page).toHaveURL(`/d/${created}`);
    return page;
  },
  async "makes the splitter as well, and hands out its address"() {
    const page = await open("/create");
    const before = await ownedBy(VISITOR);
    await connect(page);
    await toReview(page, { splitter: { share: "12.5", beneficiary: address("a treasury") } });
    await says(page, "Nobody can ever change the payout asset, the review period, the claim window or the percentage of the splitter.");
    await agree(page);
    await button(page, "Create distributor").click();
    await isReady(page);
    await says(page, "Send revenue to the splitter");
    const transaction = await main(page).getByRole("link", { name: /^View transaction/ }).getAttribute("href");
    expect(transaction).toMatch(/\/tx\/0x[0-9a-f]{64}$/);
    const [created] = await newOnes(VISITOR, before);
    const { splitters: [splitter] } = await get(`/distributors/${created}`);
    expect(splitter).toMatchObject({ beneficiary: address("a treasury"), shareBps: 1_250 });
    const treasury = getAddress(address("a treasury")).replace(/^(.{6}).+(.{4})$/, "$1…$2");
    await says(page, `The splitter passes 12.5% of the ETH it receives on to the distributor. The rest, and all other tokens, belong to ${treasury}. The rest waits in the splitter until someone sends it there. Anyone can do that on the public page.`);
    await says(page, getAddress(splitter.address));
    await expect(page.getByText(getAddress(created), { exact: true })).toHaveCount(0);
    await page.reload();
    await says(page, getAddress(splitter.address));
    await expect(main(page).getByRole("link", { name: /^View transaction/ })).toHaveAttribute("href", transaction);
    // The public page leads nobody around the splitter, either.
    const visitor = await open(`/d/${created}`, { hasWallet: false });
    await says(visitor, "All ETH sent here goes to the recipients. To share only 12.5%, send it to the splitter instead:");
    await says(visitor, "Send ETH to this distributor or to its splitter, from any wallet or contract.");
    await button(page, "Create another distributor").click();
    await says(page, "Which asset will recipients get?");
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(page.getByRole("heading", { level: 1 })).toBeInViewport();
    return page;
  },
  async "hands out nothing but the address for a token, because a request of ETH would fail"() {
    const page = await open("/create", { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
    const before = await ownedBy(VISITOR);
    await connect(page);
    await toReview(page, { asset: /^WETH\b/ });
    await agree(page);
    await button(page, "Create distributor").click();
    await isReady(page);
    const [created] = await newOnes(VISITOR, before);
    await says(page, getAddress(created));
    await says(page, /^Send only WETH on Robinhood Chain Testnet\./);
    // 42 letters fit into 29 squares a side, and a request doesn't.
    await expect(code(page)).toHaveAttribute("viewBox", "-4 -4 37 37");
    // The link of a message stays in one piece on a phone, too.
    await field(page, "Amount").fill("0.1");
    await button(page, "Send first funds").click();
    await toast(page, "Sent 0.1 WETH");
    expect(await linesOf(page.getByRole("status").getByRole("link", { name: /^View transaction/ }))).toBe(1);
    return page;
  },
  async "tells whoever has left the page that the distributor exists by now"() {
    const page = await open("/create", { storage: { fixtureDelay: SLOW_MS } });
    await connect(page);
    await toReview(page);
    await agree(page);
    await button(page, "Create distributor").click();
    await expect(main(page).getByText(/^Sending/)).toBeVisible();
    await page.getByRole("banner").getByRole("link", { name: "Explore" }).click();
    await expect(page).toHaveURL("/explore");
    await toast(page, "Distributor created");
    await page.getByRole("banner").getByRole("link", { name: "Create" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your distributor is ready");
    return page;
  },
  async "keeps the summary in sight in a wide window, and shows only amounts in it"() {
    const page = await open("/create", { hasWallet: false, viewport: { width: 1280, height: 800 } });
    const summary = page.getByRole("complementary", { name: "Summary" });
    const title = summary.getByRole("heading", { name: "Summary" });
    const fact = (label) => summary.locator("dt", { hasText: label }).locator("xpath=following-sibling::dd");
    await toRecipients(page);
    await choose(page, /^Fixed list/);
    await field(page, "Recipients and shares").fill(`${address("first")}, 1`);
    await next(page);
    await expect(fact("Minimum pool")).toHaveText("0.01 ETH");
    await field(page, "Minimum pool").fill("abc");
    await field(page, "Minimum payout").fill("");
    await expect(fact("Minimum pool")).toHaveText("Not set yet");
    await expect(fact("Minimum payout")).toHaveText("Not set yet");
    await field(page, "Minimum pool").fill("0.50");
    await field(page, "Minimum payout").fill("0");
    await expect(fact("Minimum pool")).toHaveText("0.5 ETH");
    await expect(fact("Minimum payout")).toHaveText("0 ETH");
    await next(page);
    await isStep(page, "Fixed share");
    await next(page);
    await isStep(page, "Review");
    await heading(page, "Operators").scrollIntoViewIfNeeded();
    await expect(title).toBeInViewport();
    // It ends together with the step, and is higher than what is left of the window there.
    await button(page, "Back").scrollIntoViewIfNeeded();
    await expect(summary.locator("dd").last()).toBeInViewport();
    return page;
  },
  async "names the steps in one line as soon as there is room"() {
    const page = await open("/create", { hasWallet: false, viewport: { width: 704, height: 900 } });
    await toRecipients(page);
    const steps = page.getByRole("list", { name: "Steps" });
    for (const name of ["Payout asset", "Recipients", "Schedule", "Fixed share", "Review"]) {
      const text = steps.getByText(name, { exact: true });
      await expect(text).toBeInViewport({ ratio: 1 });
      expect(await linesOf(text), name).toBe(1);
    }
    await expect(steps.getByText("3", { exact: true })).toBeHidden();
    await page.setViewportSize({ width: 703, height: 900 });
    await expect(steps.getByText("3", { exact: true })).toBeVisible();
    return page;
  },
  async "gives the calendar of the start the same ring as everything else"() {
    const page = await open("/create", { hasWallet: false });
    await toRecipients(page);
    await choose(page, /^Fixed list/);
    await field(page, "Recipients and shares").fill(`${address("first")}, 1`);
    await next(page);
    const start = page.getByLabel("Start", { exact: true });
    await start.focus();
    // The browser goes through day, month, year and time first. Its button counts as the field, but isn't it.
    const isInside = () => start.evaluate((element) => element.matches(":focus-within:not(:focus)"));
    for (let press = 0; press < 10 && !(await isInside()); press++) await page.keyboard.press("Tab");
    expect(await isInside()).toBe(true);
    const session = await page.context().newCDPSession(page);
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    const { root } = await session.send("DOM.getDocument", { depth: -1, pierce: true });
    const all = (node) => [node, ...[...(node.children ?? []), ...(node.shadowRoots ?? [])].flatMap(all)];
    const indicator = all(root).find(({ attributes = [] }) => attributes.includes("-webkit-calendar-picker-indicator"));
    const { computedStyle } = await session.send("CSS.getComputedStyleForNode", { nodeId: indicator.nodeId });
    const style = Object.fromEntries(computedStyle.map(({ name, value }) => [name, value]));
    const leaf = await page.evaluate(() => {
      const probe = document.createElement("i");
      probe.className = "text-leaf";
      document.body.append(probe);
      return getComputedStyle(probe).color;
    });
    expect([style["outline-style"], style["outline-width"], style["outline-color"]]).toEqual(["solid", "2px", leaf]);
    return page;
  },
  async "keeps every entry, and names everything that is missing"() {
    const page = await open("/create", { hasWallet: false });
    const isMarked = async (problem) => {
      await says(page, problem);
      await expect(page.locator("form :focus")).toHaveAttribute("aria-invalid", "true");
    };
    await says(page, "Which asset will recipients get?");
    await next(page);
    await isMarked("Choose the asset that recipients will get.");
    await toRecipients(page, /^USDG\b/);
    await next(page);
    await isMarked("Choose who gets paid.");
    await choose(page, /^Token holders/);
    await next(page);
    await isMarked("Enter the address of the token.");
    await choose(page, /^Fixed list/);
    await next(page);
    await isMarked("Enter at least one recipient.");
    await field(page, "Recipients and shares").fill(`${address("first")}, 60\n0x12, 40\n${address("first")}, 5`);
    await isMarked("2 lines need attention.");
    await says(page, "Line 2: an address is 0x and 40 characters, digits or letters from a to f.");
    await says(page, "Line 3: this address is already on line 1.");
    await field(page, "Recipients and shares").fill(`${address("first")}, 1\n${address("second")}, 3`);
    await expect(rows(page, "Recipients and their parts")).toHaveText([/75%/, /25%/]);
    await next(page);

    await field(page, "Minimum pool").fill("5001");
    await field(page, "Review period").fill("8");
    await page.getByRole("combobox", { name: "Review period, unit" }).selectOption({ label: "days" });
    await field(page, "Claim window").fill("");
    await next(page);
    await isMarked("One epoch pays out at most 5,000 USDG, so a larger minimum would never be reached.");
    await says(page, "The review period can be 2 minutes to 7 days.");
    await says(page, "Enter a whole number.");
    await says(page, "Enter a start and a review period to see when the first epoch closes.");
    await field(page, "Minimum pool").fill("12.5");
    await field(page, "Review period").fill("7");
    await next(page);
    await says(page, "The review period has to be shorter than the period, which is 7 days.");
    await field(page, "Review period").fill("2");
    await field(page, "Claim window").fill("30");
    await page.getByRole("combobox", { name: "Claim window, unit" }).selectOption({ label: "days" });

    await page.reload();
    await isStep(page, "Schedule");
    await expect(field(page, "Minimum pool")).toHaveValue("12.5");
    await next(page);
    await choose(page, /^Yes/);
    await next(page);
    await isMarked("Enter a percentage from 0.01 to 99.99.");
    await choose(page, /^No/);
    await next(page);
    await isStep(page, "Review");
    await expect(button(page, "Create distributor")).toHaveCount(0);
    await button(page, "Change schedule").click();
    await expect(field(page, "Review period")).toHaveValue("2");
    return page;
  },
  async "asks for the owner and both promises before anything is sent"() {
    const page = await open("/create");
    await connect(page);
    await toReview(page);
    await field(page, "Owner").fill(`0x${"0".repeat(40)}`);
    await button(page, "Create distributor").click();
    await says(page, "This is the zero address. Nobody can use it.");
    await expect(field(page, "Owner")).toBeFocused();
    await expect(page.getByText("Confirm this to go on.")).toHaveCount(2);
    // Each of them belongs to the box above it, so the next box is further away.
    const [first, second] = await page.getByText("Confirm this to go on.").all();
    const [above, below] = await page.getByRole("checkbox").all();
    const [box, error, other] = await Promise.all([above, first, below].map((element) => element.boundingBox()));
    expect(other.y - error.y - error.height).toBeGreaterThanOrEqual(24);
    expect(error.y - box.y - box.height).toBeLessThan(24);
    await expect(second).toBeVisible();
    return page;
  },
  async "shows who gets paid before anything is signed"() {
    const holders = await open("/create");
    await connect(holders);
    await toReview(holders, { holders: true });
    await expect(main(holders).getByText(getAddress(ROSE.address), { exact: true })).toHaveCount(1);
    expect(holders.problems).toEqual([]);
    const page = await open("/create");
    await connect(page);
    await toReview(page);
    const recipients = main(page).getByRole("listitem").filter({ hasText: /%$/ });
    await expect(recipients).toHaveText([["first", 60], ["second", 40]].map(([name, part]) => new RegExp(`${getAddress(address(name))}.*${part}%$`)));
    await expect(main(page).getByText("Show recipients")).toHaveCount(0);
    // Eleven are too many for the open page.
    const many = Array.from({ length: 11 }, (_, index) => `${address(`one of many ${index}`)}, ${100 - index}`);
    for (let step = 0; step < 3; step += 1) await button(page, "Back").click();
    await field(page, "Recipients and shares").fill(many.join("\n"));
    for (let step = 0; step < 3; step += 1) await next(page);
    await isStep(page, "Review");
    await expect(recipients).toHaveCount(0);
    await main(page).getByText("Show recipients").click();
    await expect(recipients).toHaveCount(11);
    await expect(recipients.first()).toContainText(getAddress(address("one of many 0")));
    return page;
  },
  async "takes a list of 500 without a pause, pasted or from a file"() {
    const lines = Array.from({ length: 500 }, (_, index) => `${address(`recipient ${index}`)}, ${index + 1}`);
    const page = await open("/create", { hasWallet: false });
    await toRecipients(page);
    await choose(page, /^Fixed list/);
    const list = field(page, "Recipients and shares");
    const started = Date.now();
    await list.fill(lines.join("\n"));
    await says(page, "500 recipients");
    const pasted = Date.now() - started;
    await list.press("End");
    const typing = Date.now();
    await list.pressSequentially("1234567890");
    await expect(list).toHaveValue(/1234567890/);
    console.log(`      500 lines were read after ${pasted} ms, and ten more digits took ${Date.now() - typing} ms`);
    await list.fill("");
    await page.locator('input[type="file"]').setInputFiles({ name: "list.csv", mimeType: "text/csv", buffer: Buffer.from(`\ufeffaddress,share\r\n${lines.join("\r\n")}\r\n`) });
    await says(page, "500 recipients");
    await button(page, "Show all 500 recipients").click();
    await expect(rows(page, "Recipients and their parts")).toHaveCount(500);
    await page.locator('input[type="file"]').setInputFiles({ name: "list.csv", mimeType: "text/csv", buffer: Buffer.from([...lines, `${address("one more")}, 1`].join("\n")) });
    await next(page);
    await says(page, "The list has 501 recipients. It can have at most 500.");
    return page;
  },
  async "goes on asking while a token is still being read, and refuses tokens that can't be counted"() {
    let isReading = 2;
    const page = await open("/create", {
      hasWallet: false,
      prepare: changeAnswers(`${API}/v1/tokens/*/preflight`, () => (isReading-- > 0 ? refusal(503, "UPSTREAM_UNAVAILABLE") : null)),
    });
    await toRecipients(page);
    await choose(page, /^Token holders/);
    await field(page, "Token address").fill(FERN.address);
    await says(page, "Still reading this token's history. For an old or busy token, this can take a while.");
    await says(page, new RegExp(`^Contracts that didn't move ${FERN.symbol} in the last 24 hours are missing from this list\\.`));
    await expect(page.getByRole("link", { name: /^all holders/ })).toHaveAttribute("href", new RegExp(`/token/${FERN.address}\\?tab=holders$`));
    await expect(page.getByRole("checkbox", { name: /^Burn address/ })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: /^UniswapV3Pool/ })).not.toBeChecked();
    for (const [token, problem] of [
      [UNUSABLE_TOKENS.NOT_ERC20, "This address isn't an ERC-20 token."],
      [UNUSABLE_TOKENS.CAPACITY, "This token has more transfers than one epoch can hold."],
      [UNUSABLE_TOKENS.BALANCES_DONT_RECONCILE, "This token changes balances without transfer events, so shares can't be computed."],
    ]) {
      await field(page, "Token address").fill(token);
      await says(page, problem);
      await next(page);
      await expect(field(page, "Token address")).toBeFocused();
    }
    return page;
  },
  async "gives up on a token that never ends, and says what to do"() {
    const page = await open("/create", { hasWallet: false, prepare: changeAnswers(`${API}/v1/tokens/*/preflight`, () => refusal(503, "UPSTREAM_UNAVAILABLE")) });
    await toRecipients(page);
    await choose(page, /^Token holders/);
    await field(page, "Token address").fill(ROSE.address);
    await expect(page.getByText("Azara is still reading this token's history. Try again in a few minutes.")).toBeVisible({ timeout: 20_000 + patience });
    await expect(button(page, "Try again")).toBeVisible();
    // Nothing goes on by itself anymore, so nobody is told to wait.
    await next(page);
    await says(page, "This token has to be checked before you can go on.");
    await expect(field(page, "Token address")).toBeFocused();
    await expect(page.getByText(/^Wait/)).toHaveCount(0);
    return page;
  },
  async "makes one distributor, also after a no in the wallet"() {
    const page = await open("/create");
    const before = await ownedBy(VISITOR);
    await connect(page);
    await toReview(page);
    await agree(page);
    await set(page, "fixtureDecline", "1");
    await button(page, "Create distributor").click();
    await says(page, DECLINED);
    expect(await newOnes(VISITOR, before)).toEqual([]);
    await unset(page, "fixtureDecline");
    await button(page, "Create distributor").click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your distributor is ready");
    expect(await newOnes(VISITOR, before)).toHaveLength(1);
    return page;
  },
  async "finds the new distributor after a reload in the middle"() {
    const page = await open("/create", { storage: { fixtureDelay: SLOW_MS } });
    const before = await ownedBy(VISITOR);
    await connect(page);
    await toReview(page);
    await agree(page);
    await button(page, "Create distributor").click();
    await expect(main(page).getByText(/^Sending/)).toBeVisible();
    await page.reload();
    await says(page, "Your wallet was already asked to create this distributor. If you confirmed it, the distributor opens here as soon as it exists.");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your distributor is ready", { timeout: 10_000 + patience });
    const made = await newOnes(VISITOR, before);
    expect(made).toHaveLength(1);
    await says(page, getAddress(made[0]));
    return page;
  },
  async "never makes a second one when the answer of the first got lost"() {
    let isLost = true;
    const page = await open("/create", {
      prepare: (own) => own.route(`${API}/rpc`, async (route) => {
        const asked = route.request().postDataJSON();
        const response = await route.fetch();
        // The wallet sends it, but the page only hears that something went wrong.
        if (isLost && asked.method === "eth_sendTransaction") {
          isLost = false;
          return await route.fulfill({ response, json: { jsonrpc: "2.0", id: asked.id, error: { code: -32000, message: "timeout" } } });
        }
        return await route.fulfill({ response });
      }),
    });
    const before = await ownedBy(VISITOR);
    await connect(page);
    await toReview(page);
    await agree(page);
    await button(page, "Create distributor").click();
    await says(page, "Your wallet couldn't send this transaction.");
    await button(page, "Create distributor").click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your distributor is ready");
    expect(await newOnes(VISITOR, before)).toHaveLength(1);
    return page;
  },
  async "sends nothing when the server stored other rules"() {
    const page = await open("/create", {
      prepare: changeAnswers(`${API}/v1/policies`, (route) => (route.request().method() === "POST" ? { json: { policyHash: `0x${"ab".repeat(32)}` } } : null)),
    });
    const before = await ownedBy(VISITOR);
    await connect(page);
    await toReview(page);
    await agree(page);
    await button(page, "Create distributor").click();
    await says(page, "The server stored different rules from the ones you entered. Nothing was sent.");
    expect(await newOnes(VISITOR, before)).toEqual([]);
    return page;
  },
  async "asks for nothing when an entry has changed while the rules were on their way"() {
    let go;
    const page = await open("/create", {
      prepare: (own) => own.route(`${API}/v1/policies`, async (route) => {
        if (route.request().method() === "POST") await new Promise((done) => { go = done; });
        await route.continue();
      }),
    });
    const before = await ownedBy(VISITOR);
    await connect(page);
    await toReview(page);
    await agree(page);
    await button(page, "Create distributor").click();
    await says(page, "Publishing the rules, so that anyone can check them. This can take up to 45 seconds.");
    await expect(field(page, "Owner")).not.toBeEditable();
    await page.getByRole("checkbox").first().uncheck();
    go();
    await says(page, "The entries have changed in the meantime, so nothing was sent. Check them and try again.");
    await expect(field(page, "Owner")).toBeEditable();
    expect(await newOnes(VISITOR, before)).toEqual([]);
    return page;
  },
  async "starts again with the asset when an old draft names one that is gone"() {
    const page = await open("/create", { hasWallet: false });
    await toRecipients(page);
    await page.evaluate(() => {
      const draft = JSON.parse(sessionStorage.getItem("azara_create"));
      sessionStorage.setItem("azara_create", JSON.stringify({ ...draft, step: 3, entries: { ...draft.entries, asset: `0x${"12".repeat(20)}` } }));
    });
    await page.reload();
    await isStep(page, "Payout asset");
    await next(page);
    await says(page, "Choose the asset that recipients will get.");
    await choose(page, /^ETH\b/);
    await isStep(page, "Payout asset");
    await next(page);
    await isStep(page, "Recipients");
    return page;
  },
  async "says how much gas is missing, and on which network it works"() {
    const page = await open("/create", { storage: { fixtureAccount: PENNILESS, fixtureChain: "0x1" } });
    await connect(page);
    await toReview(page);
    await agree(page);
    await says(page, "Switch to Robinhood Chain Testnet to continue.");
    await areInOneRow(page, "Switch network", "Back", "Switch to Robinhood Chain Testnet to continue.");
    await main(page).getByRole("button", { name: "Switch network" }).click();
    await button(page, "Create distributor").click();
    await says(page, /^You need about [\d.]+ ETH for gas\./);
    return page;
  },
};

// ------------------------------------------------------- /manage

async function manage(at, { account = VISITOR, storage = {}, ...options } = {}) {
  const page = await open(`/manage/${at}`, { storage: { fixtureAccount: account, ...storage }, ...options });
  await connect(page);
  return page;
}

const managing = {
  async "lists what the wallet owns, and opens any other by its address"() {
    const page = await open("/manage");
    await says(page, "Connect a wallet to see its distributors.");
    await connect(page);
    await expect(rows(page, "Your distributors")).toHaveCount(3);
    for (const width of [768, 1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      for (const head of await page.getByRole("table", { name: "Your distributors" }).getByRole("columnheader").all()) expect(await linesOf(head)).toBe(1);
    }
    await field(page, "Distributor address").fill("0x12");
    await button(page, "Open distributor").click();
    await says(page, "An address is 0x and 40 characters, digits or letters from a to f.");
    await field(page, "Distributor address").fill(JUNIPER);
    await button(page, "Open distributor").click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Manage Juniper");
    return page;
  },
  async "hands out the funding address again, and the splitter's for a part"() {
    const { splitters: [own] } = await get(`/distributors/${FERN_EXCHANGE}`);
    const page = await manage(FERN_EXCHANGE, { permissions: ["clipboard-read", "clipboard-write"] });
    const place = section(page, "Funding address");
    const copied = () => page.evaluate(() => window.navigator.clipboard.readText());
    await place.getByRole("button", { name: "Copy funding address" }).click();
    expect(await copied()).toBe(getAddress(FERN_EXCHANGE));
    await says(place, "All WETH sent here goes to the recipients. To share only 12.5%, send it to the splitter instead:");
    await place.getByRole("button", { name: /^Copy splitter/ }).click();
    expect(await copied()).toBe(getAddress(own.address));
    await page.goto(`/manage/${ROSE_GARDEN}`);
    await says(place, /^Fund this address only with ETH on Robinhood Chain Testnet\./);
    await expect(place.getByText(/splitter/)).toHaveCount(0);
    return page;
  },
  async "shows the distributors of a wallet that the browser remembers, and nothing jumps"() {
    const invitation = "Connect a wallet to see its distributors.";
    for (const viewport of [{ width: 360, height: 740 }, { width: 1280, height: 900 }]) {
      for (const [account, ending] of [[VISITOR, "Period ends"], [address("no issuer"), "This wallet doesn't own a distributor."]]) {
        const page = await open("/manage", { viewport, storage: { fixtureAccount: account }, prepare: watchLoading(invitation) });
        await says(page, invitation);
        await expect(field(page, "Distributor address")).toBeVisible();
        expect(await page.evaluate(() => window.jumps), "jumps without a wallet").toBeLessThanOrEqual(0.02);
        await connect(page);
        await slowDown(page);
        await page.reload();
        await expect(main(page).getByText(ending).first()).toBeAttached();
        await expect(field(page, "Distributor address")).toBeVisible();
        await page.waitForLoadState("networkidle");
        const { jumps, wasThere } = await page.evaluate(() => ({ jumps: window.jumps, wasThere: window.wasThere }));
        console.log(`      ${viewport.width} px, ${ending}: layout shift ${jumps.toFixed(4)}`);
        expect(jumps, "jumps with a remembered wallet").toBeLessThanOrEqual(0.02);
        expect(wasThere, "an invitation for somebody who has connected a wallet").toBe(false);
        expect(page.problems).toEqual([]);
        await page.context().close();
      }
    }
    return await open("/manage");
  },
  async "keeps everything in its place when no wallet was connected here"() {
    const placesOf = (page) => page.locator("main form, footer").evaluateAll((places) => places.map((place) => place.getBoundingClientRect().toJSON()));
    for (const width of [360, 500, 640, 768, 1024, 1280]) {
      const viewport = { width, height: 740 };
      // Without scripts, the page stays the way it came from the server.
      const [before, after] = [await open("/manage", { viewport, javaScriptEnabled: false }), await open("/manage", { viewport })];
      await says(after, "Connect a wallet to see its distributors.");
      expect(await placesOf(after), `at ${width} px`).toEqual(await placesOf(before));
      for (const page of [before, after]) await page.context().close();
    }
    return await open("/manage");
  },
  async "goes on trying when it can't load the list, and leaves the rest of the page alone"() {
    let isDown = true;
    const page = await open("/manage", {
      prepare: changeAnswers(`${API}/v1/distributors?*`, async () => {
        await new Promise((done) => setTimeout(done, 1_000));
        return isDown ? refusal(503, "UPSTREAM_UNAVAILABLE") : null;
      }),
    });
    await connect(page);
    const problem = main(page).getByRole("alert");
    await says(problem, "We can't load this right now. Your funds aren't affected.");
    await field(page, "Distributor address").fill(JUNIPER);
    const tryAgain = problem.getByRole("button", { name: "Try again" });
    await tryAgain.click();
    await expect(tryAgain).toHaveAttribute("aria-busy", "true");
    await expect(field(page, "Distributor address")).toHaveValue(JUNIPER);
    await expect(tryAgain).not.toHaveAttribute("aria-busy", "true");
    isDown = false;
    await tryAgain.click();
    await expect(rows(page, "Your distributors")).toHaveCount(3);
    await expect(field(page, "Distributor address")).toHaveValue(JUNIPER);
    return page;
  },
  async "says that no distributor is at an address, and leads back"() {
    const page = await open("/manage");
    await field(page, "Distributor address").fill(address("nothing here"));
    await button(page, "Open distributor").click();
    const title = page.getByRole("heading", { level: 1 });
    await expect(title).toHaveText("There is no distributor at this address.");
    expect((await page.reload()).status()).toBe(404);
    await expect(title).toHaveText("There is no distributor at this address.");
    await expect(page).toHaveTitle(/^Distributor not found/);
    await main(page).getByRole("link", { name: "Manage", exact: true }).click();
    await expect(title).toHaveText("Manage");
    return page;
  },
  async "takes a distributor over that was offered"() {
    const page = await manage(JUNIPER);
    await says(page, "The issuer offers you this distributor. Once you accept, only you can stop its epochs, schedule changes and return other tokens.");
    await expect(button(page, "Schedule new rules")).toHaveCount(0);
    await button(page, "Accept ownership").click();
    await toast(page, "Ownership accepted");
    await expect(button(page, "Schedule new rules")).toBeVisible();
    await expect(heading(page, "Manage Juniper")).toBeFocused();
    expect((await get(`/distributors/${JUNIPER}`)).owner).toBe(VISITOR);
    return page;
  },
  async "stops an epoch, and proposes its period again"() {
    const { items: [latest] } = await get(`/distributors/${ROSE_GARDEN}/epochs`);
    const page = await manage(ROSE_GARDEN);
    await button(page, "Stop this epoch").click();
    const dialog = page.getByRole("dialog", { name: `Stop epoch ${latest.id}?` });
    await says(dialog, `This cancels epoch ${latest.id}. Its ${formatAmount(BigInt(latest.total), 18)} ETH returns to the pool. You can propose it again later.`);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(button(page, "Stop this epoch")).toBeFocused();
    await button(page, "Stop this epoch").click();
    await dialog.getByRole("button", { name: "Stop this epoch" }).click();
    await toast(page, `Epoch ${latest.id} stopped`);
    await expect(dialog).toBeHidden();
    await says(page, new RegExp(`^You stopped epoch ${latest.id}\\.`));
    await expect(heading(page, "Latest epoch")).toBeFocused();
    await button(page, "Propose again").click();
    await toast(page, "Azara will propose the period again");
    await expect(button(page, "Propose again")).toHaveCount(0);
    await expect(heading(page, "Latest epoch")).toBeFocused();
    await says(page, /^The last period ended on .+\. Its epoch is being prepared, and appears here once it is proposed\.$/);
    expect((await get(`/distributors/${ROSE_GARDEN}`)).hold).toBeNull();
    return page;
  },
  async "promises no epoch for a period that the issuer has just stopped"() {
    let isLate = true;
    const path = `/distributors/${ROSE_GARDEN}`;
    const before = await get(path);
    // For some seconds, the API doesn't know of the stop. The period that would have come next is over as well.
    const next = { ...before.nextEpoch, periodEnd: Math.floor(Date.now() / 1_000) - 60, pool: "1000", belowMinimum: false };
    const old = { ...before, nextEpoch: next };
    const page = await manage(ROSE_GARDEN, { prepare: changeAnswers(`${API}/v1${path}`, () => (isLate ? { json: old } : null)) });
    await button(page, "Stop this epoch").click();
    await page.getByRole("dialog").getByRole("button", { name: "Stop this epoch" }).click();
    await says(page, /^There is nothing to stop right now\./);
    for (let answers = 0; answers < 2; answers += 1) await page.waitForResponse(`${API}/v1${path}`);
    await expect(page.getByText(/is being prepared/)).toHaveCount(0);
    isLate = false;
    await says(page, /^You stopped epoch \d+\./);
    return page;
  },
  async "says what becomes of the last period while it has no epoch"() {
    const placeOf = async (distributor) => {
      const { owner } = await get(`/distributors/${distributor}`);
      const place = section(await manage(distributor, { account: owner }), "Latest epoch");
      await says(place, "There is nothing to stop right now. You can stop an epoch from its proposal until claims open.");
      return place;
    };
    const [nobody, enoughNow, over] = [await placeOf(MEADOW_9), await placeOf(MEADOW_10), await placeOf(MEADOW_11)];
    await says(nobody, /^The last period ended on .+\. By these rules, nobody would have got a payout, so this period joins the next one\.$/);
    await expect(enoughNow.getByText(/^The last period ended/)).toHaveCount(0);
    await says(over, /^The last period ended on .+\. Its epoch is being prepared, and appears here once it is proposed\.$/);
    return over.page();
  },
  async "says that an expired proposal won't pay out, and leads to its page"() {
    const { owner } = await get(`/distributors/${THISTLE}`);
    const page = await manage(THISTLE, { account: owner });
    const place = section(page, "Latest epoch");
    await says(place, /^Epoch 3 was meant to pay out .+ The attester didn't confirm it in time, so it can't open for claims anymore\.$/);
    await place.getByRole("link", { name: "Epoch 3", exact: true }).click();
    await expect(page).toHaveURL(`/d/${THISTLE}/epochs/3`);
    await expect(heading(page, "Epoch 3")).toBeVisible();
    return page;
  },
  async "says until when there is nothing to stop"() {
    const { nextEpoch } = await get(`/distributors/${FERN_EXCHANGE}`);
    const page = await manage(FERN_EXCHANGE);
    const place = section(page, "Latest epoch");
    await says(place, "There is nothing to stop right now. You can stop an epoch from its proposal until claims open.");
    await says(place, `The running period ends on ${dateText(nextEpoch.periodEnd)}.`);
    return page;
  },
  async "explains why an epoch can't be stopped anymore"() {
    const page = await manage(ROSE_GARDEN, { storage: { fixtureDelay: SLOW_MS } });
    await button(page, "Stop this epoch").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Stop this epoch" }).click();
    await expect(dialog.getByText(/^Sending/)).toBeVisible();
    // The attester was faster.
    const { epochCount, operators: { attester } } = await get(`/distributors/${ROSE_GARDEN}`);
    await sendAs(attester, ROSE_GARDEN, "cancel", [BigInt(epochCount)]);
    // The dialog closes as soon as the page notices that there is nothing left to stop.
    await toast(page, "This epoch is open for claims already, or somebody has stopped it.");
    await says(page, /There is nothing to stop right now\./);
    await expect(dialog).toBeHidden();
    // The next epoch comes at any moment, so the end of the running period isn't what to wait for.
    await expect(page.getByText(/period ends on/)).toHaveCount(0);
    return page;
  },
  async "schedules new rules next to the old ones, and takes them back"() {
    const page = await manage(ROSE_GARDEN);
    await button(page, "Schedule new rules").click();
    await expect(field(page, "Token address")).toHaveValue(getAddress(ROSE.address));
    // Nothing has changed yet, so there is nothing to schedule.
    await expect(button(page, "Schedule new rules")).toBeDisabled();
    await says(page, "These rules apply already.");
    await areInOneRow(page, "Schedule new rules", "Close", "These rules apply already.");
    await page.getByRole("combobox", { name: "Period", exact: true }).selectOption({ label: "Every 30 days" });
    await field(page, "Minimum pool").fill("0.5");
    const changes = page.getByRole("table", { name: "Rules now and after the change" });
    await expect(changes).toContainText("30 days");
    await expect(changes).toContainText("0.5 ETH");
    await says(page, /^Takes effect for the first period that starts after .+\. Until then everyone sees the change on the public page, and you can take it back\.$/);
    await button(page, "Schedule new rules").click();
    await toast(page, "New rules scheduled");
    await says(page, "New rules are scheduled");
    await expect(heading(page, "Rules")).toBeFocused();
    await says(page, /^Takes effect for the first period that starts after .+\.$/);
    const { pendingPolicy } = await get(`/distributors/${ROSE_GARDEN}`);
    expect(pendingPolicy.policy).toMatchObject({ periodSeconds: "2592000", minPool: "500000000000000000" });
    await button(page, "Take the new rules back").click();
    await toast(page, "New rules taken back");
    await expect(page.getByText("New rules are scheduled")).toHaveCount(0);
    return page;
  },
  async "compares two fixed lists address by address"() {
    const page = await manage(MEADOW_6, { account: address("issuer of Meadow 6") });
    await button(page, "Schedule new rules").click();
    const [stays, leaves, comes] = [VISITOR, address("juniper a"), address("somebody else")];
    const enter = (...lines) => field(page, "Recipients and shares").fill(lines.join("\n"));
    const changes = rows(page, "Shares that change");
    const cellsOf = (account) => changes.filter({ has: page.getByTitle(getAddress(account)) }).getByRole("cell");
    // Both shares are still there, but the other way round.
    await enter(`${stays}, 2`, `${leaves}, 3`);
    await expect(cellsOf(stays)).toHaveText([/60%$/, /40%$/]);
    await expect(cellsOf(leaves)).toHaveText([/40%$/, /60%$/]);
    // Twice as much for everybody is the same part for everybody.
    await enter(`${stays}, 6`, `${leaves}, 4`);
    await expect(rows(page, "Rules now and after the change")).toHaveCount(6);
    await expect(changes).toHaveCount(0);
    await enter(`${stays}, 3`, `${comes}, 2`);
    await expect(changes).toHaveCount(2);
    await expect(cellsOf(leaves)).toHaveText([/40%$/, /Not on the list$/]);
    await expect(cellsOf(comes)).toHaveText([/Not on the list$/, /40%$/]);
    return page;
  },
  async "shows a change that the API doesn't know yet"() {
    let isLate = false;
    const old = await get(`/distributors/${ROSE_GARDEN}`);
    const page = await manage(ROSE_GARDEN, { prepare: changeAnswers(`${API}/v1/distributors/${ROSE_GARDEN}`, () => (isLate ? { json: old } : null)) });
    await button(page, "Schedule new rules").click();
    await field(page, "Minimum pool").fill("0.75");
    isLate = true;
    await button(page, "Schedule new rules").click();
    await toast(page, "New rules scheduled");
    await expect(page.getByText("Reading the new rules")).toBeAttached();
    await expect(button(page, "Take the new rules back")).toBeVisible();
    isLate = false;
    await expect(page.getByText("Reading the new rules")).toHaveCount(0);
    await expect(section(page, "Rules").getByRole("table")).toContainText("0.75 ETH");
    return page;
  },
  async "keeps rules that count already, and schedules others after them"() {
    const page = await manage(MEADOW_6, { account: address("issuer of Meadow 6") });
    const place = section(page, "Rules");
    const current = place.getByText(/addresses split the pool by fixed shares\./);
    await says(place, "New rules have taken effect");
    await says(place, /^They count for the period that began on .+ UTC, so you can't take them back anymore\.$/);
    await expect(current).toBeVisible();
    await expect(page.getByRole("table", { name: "Rules before the change and now" })).toBeVisible();
    await expect(button(page, "Take the new rules back")).toHaveCount(0);
    await button(page, "Schedule new rules").click();
    await says(place, "These rules apply already.");
    await field(page, "Minimum pool").fill("0.5");
    await expect(place.getByText(/It replaces the rules that are scheduled now/)).toHaveCount(0);
    await button(page, "Schedule new rules").click();
    await toast(page, "New rules scheduled");
    await says(place, "New rules are scheduled");
    await expect(button(page, "Take the new rules back")).toBeVisible();
    await expect(current).toBeVisible();
    return page;
  },
  async "changes no rules while the epoch before the new ones can still be stopped"() {
    const page = await manage(MEADOW_8, { account: address("issuer of Meadow 8") });
    const place = section(page, "Rules");
    await says(place, /^They count for the period that began on .+ UTC\.$/);
    await expect(button(page, "Schedule new rules")).toBeDisabled();
    await says(place, "Epoch 1 can still be stopped. You can change the rules again once its claims are open.");
    await expect(button(page, "Take the new rules back")).toHaveCount(0);
    // Without that epoch, the time before the new rules isn't covered any more.
    await button(page, "Stop this epoch").click();
    await page.getByRole("dialog").getByRole("button", { name: "Stop this epoch" }).click();
    await toast(page, "Epoch 1 stopped");
    await says(place, "New rules are scheduled");
    await says(place, /UTC\. They start right after an epoch that covers everything before them\.$/);
    await expect(button(page, "Schedule new rules")).toBeEnabled();
    await button(page, "Take the new rules back").click();
    await toast(page, "New rules taken back");
    await expect(place.getByText("New rules are scheduled")).toHaveCount(0);
    return page;
  },
  async "takes the file with rules that nobody has published, and no other one"() {
    // Two issuers chose the same rules, and only one of them has published its own.
    const [{ policy }, { owner, policyHash, policy: missing }] = await Promise.all([OXALIS, FOXGLOVE].map((at) => get(`/distributors/${at}`)));
    expect(missing).toBeNull();
    const page = await manage(FOXGLOVE, { account: owner });
    const rules = section(page, "Rules");
    const forms = rules.locator("form").filter({ has: page.getByLabel("Policy file") });
    const [current, next] = [forms.first(), forms.last()];
    const upload = async (form, text) => {
      await form.getByLabel("Policy file").setInputFiles({ name: "policy.json", mimeType: "application/json", buffer: Buffer.from(text) });
      await form.getByRole("button", { name: "Upload policy file" }).click();
    };
    await current.getByRole("button", { name: "Upload policy file" }).click();
    await says(page, "Choose the file first.");
    await expect(current.getByLabel("Policy file")).toBeFocused();
    await upload(current, "not a policy");
    await says(page, "This file doesn't hold the rules of a distributor.");
    // The scheduled rules are others, and only their hash is known.
    await upload(next, JSON.stringify(policy));
    await says(page, "This file holds other rules. Their hash isn't the one in the contract.");
    await upload(current, JSON.stringify(policy, null, 2));
    await toast(page, "Policy file uploaded");
    await expect(forms).toHaveCount(1);
    await expect(rules).toContainText(ROSE.symbol);
    expect(await get(`/distributors/${FOXGLOVE}`)).toMatchObject({ policy, policyHash });
    return page;
  },
  async "schedules other operators, and takes them back"() {
    const page = await manage(ROSE_GARDEN);
    const place = section(page, "Advanced");
    await place.getByText("Schedule new operators").first().click();
    await says(place, /^Azara's engines stop serving this distributor after the change\./);
    const [publisher, attester] = ["New publisher", "New attester"].map((name) => field(page, name));
    await publisher.fill(`0x${"0".repeat(40)}`);
    await button(page, "Schedule new operators").click();
    await says(place, "This is the zero address. Nobody can use it.");
    await publisher.fill(address("p"));
    await attester.fill(address("p"));
    await button(page, "Schedule new operators").click();
    await says(place, "The publisher and the attester must be two different addresses.");
    // An issuer that confirms the epochs with an engine of its own.
    await publisher.fill((await get("/config")).operators.publisher);
    await attester.fill(address("a"));
    await says(place, /^Azara only proposes the epochs after the change\. You then have to run an attester /);
    await button(page, "Schedule new operators").click();
    await toast(page, "New operators scheduled");
    await says(place, /After that Azara proposes the epochs, but somebody else confirms them\.$/);
    await expect(rows(page, "Operators now and after the change")).toHaveCount(2);
    // The form has closed, and it is empty when somebody opens it once more.
    await expect(publisher).toBeHidden();
    await expect(heading(page, "Advanced")).toBeFocused();
    await place.locator("summary").click();
    await expect(publisher).toHaveValue("");
    await button(page, "Take the new operators back").click();
    await toast(page, "New operators taken back");
    await expect(page.getByText("New operators are scheduled")).toHaveCount(0);
    await expect(place.getByText("Confirmed")).toHaveCount(0);
    return page;
  },
  async "brings the operators of today to a distributor that still names old ones"() {
    const { operators: { publisher, attester } } = await get("/config");
    const page = await manage(MEADOW_4, { account: address("issuer of Meadow 4") });
    const place = section(page, "Operators");
    await says(place, /^Azara has replaced its operators\./);
    await expect(field(page, "New publisher")).toHaveValue(publisher);
    await expect(field(page, "New attester")).toHaveValue(attester);
    await says(place, "Azara runs both of these operators, so its engines serve this distributor after the change.");
    await button(page, "Schedule new operators").click();
    await toast(page, "New operators scheduled");
    await says(place, /Azara runs both of the new ones\.$/);
    expect((await get(`/distributors/${MEADOW_4}`)).pendingOperators).toMatchObject({ publisher, attester });
    return page;
  },
  async "lets anybody finish a change of operators that is due"() {
    const page = await manage(MEADOW_3);
    await says(page, "This wallet doesn't own this distributor.");
    // One line stands between both parts, and not two.
    const [above, below] = await Promise.all([
      main(page).locator(".border-y").filter({ hasText: "This wallet doesn't own this distributor." }).boundingBox(), section(page, "New operators").boundingBox(),
    ]);
    expect(above.y + above.height - below.y).toBe(1);
    await button(page, "Put the new operators into effect").click();
    await toast(page, "New operators in effect");
    expect((await get(`/distributors/${MEADOW_3}`)).operators.publisher).toBe(address("p3"));
    await expect(button(page, "Put the new operators into effect")).toHaveCount(0);
    return page;
  },
  async "offers the ownership, and takes the offer back"() {
    const page = await manage(ROSE_GARDEN);
    const owner = field(page, "New owner");
    for (const [text, problem] of [
      ["", "Enter an address."], [VISITOR, "This address already owns the distributor."],
      [ROSE_GARDEN, "A distributor can't own itself. Enter another address."],
    ]) {
      await owner.fill(text);
      await button(page, "Transfer ownership").click();
      await says(page, problem);
      await expect(owner).toBeFocused();
    }
    await owner.fill(MULTISIG);
    await button(page, "Transfer ownership").click();
    await toast(page, "Ownership offered to 0x5Afe…bEeF");
    await says(page, "You offered this distributor to the address below. You stay the issuer until it accepts.");
    await button(page, "Take the offer back").click();
    await toast(page, "Offer taken back");
    await expect(button(page, "Take the offer back")).toHaveCount(0);
    await expect(section(page, "Ownership").getByText("Confirmed")).toHaveCount(0);
    return page;
  },
  async "returns other tokens, and never the payout asset"() {
    const page = await manage(FERN_EXCHANGE);
    const token = field(page, "Token");
    const place = section(page, "Other tokens");
    await token.fill(WETH.address);
    await button(page, "Return other tokens").click();
    await expect(place.getByText("The payout asset can't be withdrawn.", { exact: true })).toBeVisible();
    await token.fill(address("nothing here"));
    await says(place, "This address isn't an ERC-20 token.");
    await token.fill(USDG.address);
    await says(place, "The distributor holds 0.25 USDG.");
    await field(page, "Amount").fill("0.3");
    await button(page, "Return other tokens").click();
    await says(place, "The distributor holds less than that.");
    await field(page, "Amount").fill("0.2");
    await button(page, "Return other tokens").click();
    await toast(page, "Returned 0.2 USDG");
    await says(place, "The distributor holds 0.05 USDG.");
    return page;
  },
  async "keeps the width of a phone when a token has a very long symbol"() {
    const page = await manage(FERN_EXCHANGE, { viewport: { width: 360, height: 740 } });
    await field(page, "Token").fill(FERN.address);
    await says(section(page, "Other tokens"), `The distributor holds 0.25 ${FERN.symbol}.`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
    return page;
  },
  async "saves a profile, and says why the server refuses one"() {
    let isRefused = true;
    const page = await manage(ROSE_GARDEN, {
      prepare: changeAnswers(`${API}/v1/distributors/*/profile`, (route) =>
        (isRefused && route.request().method() === "POST" ? refusal(403, "SIGNATURE_EXPIRED") : null)),
    });
    await button(page, "Edit profile").click();
    await expect(heading(page, "Profile")).toBeFocused();
    await field(page, "Name").fill("A name that is longer than forty characters are");
    await field(page, "Website").fill("http://rose.example");
    await button(page, "Save profile").click();
    await says(page, "Use at most 40 characters. This name has 47.");
    await says(page, "Use an address that starts with https://.");
    await field(page, "Name").fill("Rose Garden by the sea");
    await field(page, "Website").fill("rose.example");
    await set(page, "fixtureDecline", "1");
    await button(page, "Save profile").click();
    await says(page, DECLINED);
    await unset(page, "fixtureDecline");
    await button(page, "Save profile").click();
    await says(page, "The signature has expired. Sign again. If that doesn't help, check the clock of this device.");
    isRefused = false;
    await button(page, "Save profile").click();
    await toast(page, "Profile saved");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Manage Rose Garden by the sea");
    expect((await get(`/distributors/${ROSE_GARDEN}`)).profile).toMatchObject({ name: "Rose Garden by the sea", website: "https://rose.example/" });
    return page;
  },
  async "signs on a device with a wrong clock, also right after creating"() {
    for (const minutes of [-10, 10]) {
      await fetch(`${API}/reset`, { method: "POST" });
      const page = await manage(YARROW, { account: address("issuer of Yarrow"), prepare: setClockWrong(minutes) });
      await button(page, "Propose again").click();
      await toast(page, "Azara will propose the period again");
      await button(page, "Edit profile").click();
      await button(page, "Save profile").click();
      await toast(page, "Profile saved");
    }
    const page = await open("/create", { prepare: setClockWrong(10) });
    await connect(page);
    await toReview(page);
    await agree(page);
    await button(page, "Create distributor").click();
    await field(page, "Name").fill("Right on time");
    await button(page, "Save profile").click();
    await toast(page, "Profile saved");
    return page;
  },
  async "signs where the chain runs ahead of the day"() {
    await fetch(`${API}/reset?ahead=3600`, { method: "POST" });
    const page = await manage(YARROW, { account: address("issuer of Yarrow") });
    await button(page, "Propose again").click();
    await toast(page, "Azara will propose the period again");
    return page;
  },
  async "shows strangers who the issuer is, and nothing to change"() {
    const page = await open(`/manage/${ROSE_GARDEN}`, { storage: { fixtureAccount: address("a stranger") } });
    await says(page, "Connect the wallet that owns this distributor.");
    await connect(page);
    await says(page, "This wallet doesn't own this distributor.");
    for (const name of ["Stop this epoch", "Schedule new rules", "Edit profile", "Transfer ownership"]) await expect(button(page, name)).toHaveCount(0);
    await main(page).getByRole("link", { name: "manage a distributor without this website" }).click();
    await expect(page).toHaveURL("/docs/roles-and-limits#manage-without-this-website");
    await expect(page.getByRole("heading", { name: "Manage without this website" })).toBeInViewport();
    expect((await page.goto(`/manage/${address("nothing here")}`)).status()).toBe(404);
    return page;
  },
  async "takes the rights away as soon as somebody else owns it"() {
    const page = await manage(ROSE_GARDEN);
    await expect(button(page, "Transfer ownership")).toBeVisible();
    await sendAs(VISITOR, ROSE_GARDEN, "transferOwnership", [MULTISIG]);
    await sendAs(MULTISIG, ROSE_GARDEN, "acceptOwnership");
    await expect(page.getByText("This wallet doesn't own this distributor.")).toBeVisible({ timeout: 20_000 + patience });
    await expect(button(page, "Transfer ownership")).toHaveCount(0);
    return page;
  },
};

// ------------------------------------------------------- other states of the site

/** The steps that the acceptance suite takes before the contracts exist. See services/ops/src/acceptance/pre-contract.ts. */
const waiting = {
  async "keeps a finished form until the contracts exist"() {
    const page = await open("/create", { hasWallet: false });
    await toRecipients(page);
    await choose(page, /^Fixed list\b/);
    await page.locator("textarea").first().fill(`${address("first")}, 60\n${address("second")}, 40`);
    await next(page);
    await says(page, /First epoch closes/);
    await next(page);
    await says(page, "Route revenue through a splitter?");
    await next(page);
    await page.getByLabel(/owner/i).first().fill(VISITOR);
    await agree(page);
    await expect(button(page, "Create distributor")).toBeDisabled();
    await says(page, "Contracts aren't live on this network yet.");
    await page.reload();
    await isStep(page, "Review");
    await expect(page.getByLabel(/owner/i).first()).toHaveValue(VISITOR);
    return page;
  },
  async "has nothing to claim or to manage yet"() {
    const page = await open(`/claim?address=${VISITOR}`, { hasWallet: true });
    await says(page, "No payouts for this address yet.");
    await page.goto("/manage");
    await connect(page);
    await says(page, "This wallet doesn't own a distributor.");
    return page;
  },
};

const mismatch = {
  async "sends nothing while the site and its server disagree"() {
    const page = await open("/claim");
    await connect(page);
    await expect(claimAll(page)).toBeDisabled();
    await page.goto(`/manage/${ROSE_GARDEN}`);
    for (const name of ["Transfer ownership", "Return other tokens"]) await expect(button(page, name)).toBeDisabled();
    // Funds that reach the wrong contract are gone, so neither address is handed out.
    for (const path of [`/manage/${FERN_EXCHANGE}`, `/d/${FERN_EXCHANGE}`]) {
      await page.goto(path);
      await expect(button(page, "Copy funding address")).toBeDisabled();
      await expect(page.getByText(/send it to the splitter instead/)).toHaveCount(0);
    }
    await page.goto("/create");
    await toReview(page);
    await expect(button(page, "Create distributor")).toBeDisabled();
    return page;
  },
};

const down = {
  async "says that it can't load, and never invents anything"() {
    const page = await open(`/claim?address=${VISITOR}`);
    await expect(page.getByText("We can't load this right now. Your funds aren't affected.").last()).toBeVisible({ timeout: 40_000 + patience });
    for (const path of ["/create", "/manage", `/manage/${ROSE_GARDEN}`]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      if (path !== "/manage") await says(page, "We can't load this right now. Your funds aren't affected.");
    }
    return page;
  },
  async "says so on every page that the server fills with data, and lets everybody try again"() {
    const page = await open("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Revenue payouts anyone can recompute.");
    await expect(page.getByRole("region", { name: "Live numbers" })).toHaveCount(0);
    for (const [path, title] of [
      ["/explore", "Explore"], [`/d/${ROSE_GARDEN}`, /^Distributor 0x/], [`/d/${ROSE_GARDEN}/epochs/1`, "Epoch 1"], ["/status", "Status"],
    ]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
      const explanation = main(page).getByRole("alert").filter({ hasText: "We can't load this right now. Your funds aren't affected." });
      await expect(explanation.getByRole("button", { name: "Try again" })).toBeVisible();
      await expect(main(page).getByRole("table")).toHaveCount(0);
    }
    return page;
  },
};

/** What is still on its way when a page closes has nobody left to answer. */
async function close(context, name) {
  const [page] = context.pages();
  if (PICTURES !== undefined) await page?.screenshot({ path: `${PICTURES}/${SCENARIO}-${name.replace(/\W+/g, "-").slice(0, 60)}.png`, fullPage: true });
  await page?.unrouteAll({ behavior: "ignoreErrors" }); // some requests are still on their way
  await context.close();
}

const only = ONLY?.split(",");
const flows = { live: { ...claims, ...wizard, ...managing }, waiting, mismatch, down }[SCENARIO] ?? {};
let failed = 0;
for (const [name, flow] of Object.entries(flows)) {
  if (only !== undefined && !only.some((part) => name.includes(part))) continue;
  await fetch(`${API}/reset`, { method: "POST" });
  const started = Date.now();
  try {
    const page = await flow();
    expect(page.problems).toEqual([]);
    console.log(`ok    ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}: ${String(error).slice(0, 1_500)}`);
    for (const page of browser.contexts().flatMap((context) => context.pages())) console.log(`      ${page.url()} ${JSON.stringify(page.problems)}`);
  }
  for (const context of browser.contexts()) await close(context, name);
}
await browser.close();
process.exit(failed === 0 ? 0 : 1);
