// W11 and W12: the recompute in the browser of a visitor. It is worth something only while it believes
// the chain and nobody else. So answers of the API, answers of the chain and a ledger change on their
// way, and the page has to notice exactly what is wrong.
import { readFile } from "node:fs/promises";
import type { Locator, Page, Route } from "@playwright/test";
import { readEpoch } from "@azara/chain/distributor";
import type { EpochOnChain } from "@azara/chain/distributor";
import { computeEpoch, hashLedger } from "@azara/protocol";
import type { Address, EpochResult, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { epochResponse } from "@azara/protocol/api";
import type { Asset } from "@azara/protocol/api";
import { encodeFunctionData, getAddress, toHex } from "viem";
import { must, mustEqual, present } from "../check.ts";
import { changeOneByte } from "../faults/lies.ts";
import type { Notes } from "../runner.ts";
import { chooseFile, exactText, expect, readRows } from "./pages.ts";
import type { Holding, Web } from "./shared.ts";
import { passOn } from "./visits.ts";

/** The engine has to load and to work through the largest ledger that a browser takes. */
const COMPUTED_WITHIN_MS = 60_000;
const VERDICT = /^(Match|No match|Computed|Not found)$/;
const NO_PAYOUT = "This address has no payout in this epoch.";
const REPORT_IT = "Don't rely on this epoch, and report it.";

/** An epoch as the chain has it, and what its ledger leads to when somebody else computes it. */
type Known = { distributor: Address; id: number; page: string; epoch: EpochOnChain; asset: Asset; ledger: Uint8Array; result: EpochResult };

async function computeHere({ api, client }: Web, distributor: Address, id: number): Promise<Known> {
  const page = `/d/${distributor}/epochs/${id}`;
  const epoch = present(await readEpoch(client, distributor, BigInt(id)), `there is no epoch ${id} of ${distributor}`);
  const { asset } = await api.get(`/v1/distributors/${distributor}/epochs/${id}`, epochResponse);
  const ledger = new Uint8Array(await (await api.request(`/v1/ledgers/${epoch.dataHash}`)).arrayBuffer());
  const result = computeEpoch(ledger);
  mustEqual("what the ledger leads to", { dataHash: result.dataHash, root: result.root }, { dataHash: epoch.dataHash, root: epoch.root });
  return { distributor, id, page, epoch, asset, ledger, result };
}

const amountFor = ({ result: { payouts } }: Known, account: Address): bigint =>
  present(payouts.find((payout) => payout.account === account), `the ledger pays nothing to ${account}`).amount;

/** What the page concludes. The picture of the branch says it as well, in smaller letters. */
const verdictOn = (page: Page): Locator => page.getByRole("main").locator("p").filter({ hasText: VERDICT });

/** Presses the button, also for another time, and returns what the page concludes. */
export async function recompute(page: Page): Promise<string> {
  await page.getByRole("button", { name: /^Recompute( again)?$/ }).click();
  const verdict = verdictOn(page);
  await expect(verdict).toBeVisible({ timeout: COMPUTED_WITHIN_MS });
  return await verdict.innerText();
}

/** Compares whole hashes, and where the page says that two of them begin to differ. */
async function mustCompare(page: Page, name: "Root" | "Ledger hash", onChain: Hex, computed: Hex): Promise<void> {
  const read = async (label: string) => {
    const text = await page.getByText(label, { exact: true }).locator("..").textContent();
    return /0x[0-9a-f]{64}/.exec(text ?? "")?.[0];
  };
  const [first, second] = [`${name} on chain`, `${name} in your browser`];
  mustEqual("the hashes on the page", { onChain: await read(first), computed: await read(second) }, { onChain, computed });
  const at = [...onChain.matchAll(/[0-9a-f]{2}/g)].findIndex(([byte], index) => byte !== computed.slice(2 + 2 * index, 4 + 2 * index));
  const block = page.getByText(first, { exact: true }).locator("../..");
  await expect(block.getByText(at === -1 ? "Both are the same." : `They differ from byte ${at + 1} on.`)).toBeVisible();
}

async function lookUp(page: Page, account: Address, answer: string): Promise<void> {
  await page.getByRole("textbox", { name: "Look up an address in the result" }).fill(getAddress(account));
  await expect(page.getByText(answer, { exact: true })).toBeVisible();
}

/** W11 */
export async function recomputeFromChain(web: Web, { evidence }: Notes): Promise<void> {
  const { distributor, id, account } = await web.sample();
  const known = await computeHere(web, distributor, id);
  await Promise.all([
    recomputeOnPage(web, known, account), distrustApi(web, known), needNoApi(web, known, account), followChain(web, known),
    ...(web.lab === null ? [] : [web.lab.holding().then((holding) => recomputeHolders(web, holding))]),
  ]);
  evidence({ distributor, epoch: id, root: known.epoch.root, payouts: known.result.payouts.length, ledgerBytes: known.ledger.length });
}

/** The page of an epoch. The browser has to ask the chain itself, and Azara only for the ledger. */
async function recomputeOnPage(web: Web, known: Known, account: Address): Promise<void> {
  const { distributor, id, epoch, asset, ledger, result } = known;
  const question = encodeFunctionData({ abi: distributorAbi, functionName: "epoch", args: [BigInt(id)] }).slice(2);
  await web.visit("W11", known.page, async (page) => {
    const asked = listen(page, web);
    mustEqual("the verdict", await recompute(page), "Match");
    mustEqual("what the browser has asked of Azara", asked.api, [`GET /v1/ledgers/${epoch.dataHash}`]);
    must(asked.others.some((body) => body.includes(question) && body.includes(distributor.slice(2))), "the browser never asked the chain for this epoch");
    await expect(page.getByText("Your browser reached the same root that is stored on chain.")).toBeVisible();
    await mustCompare(page, "Root", epoch.root, epoch.root);
    const line = await page.getByText(/^[\d,]+ payouts? computed in \d+\.\d seconds\.$/).innerText();
    mustEqual("the number of payouts", Number(line.split(" ")[0]?.replaceAll(",", "")), result.payouts.length);

    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download ledger" }).click()]);
    const saved = new Uint8Array(await readFile(await download.path()));
    mustEqual("the saved ledger", { name: download.suggestedFilename(), hash: hashLedger(saved) }, { name: `epoch-${id}.ledger`, hash: hashLedger(ledger) });
    await lookUp(page, account, `Your share: ${exactText(amountFor(known, account), asset)}.`);
    await lookUp(page, distributor, NO_PAYOUT);
  });
}

/** Writes down what a page asks for from now on: of the API, and of everybody who isn't Azara. */
function listen(page: Page, { url, api }: Web): { api: string[]; others: string[] } {
  const asked = { api: [] as string[], others: [] as string[] };
  page.on("request", (request) => {
    const address = request.url();
    if (address.startsWith(`${api.url}/`)) asked.api.push(`${request.method()} ${address.slice(api.url.length)}`);
    else if (!address.startsWith(`${url}/`)) asked.others.push(request.postData() ?? "");
  });
  return asked;
}

/** The API tells the browser a wrong root and a wrong hash. Nothing on the page may come from there. */
async function distrustApi(web: Web, { distributor, id, page: link, epoch }: Known): Promise<void> {
  const lie = async (route: Route) => {
    const response = await passOn(route);
    const answer = epochResponse.parse(await response.json());
    await route.fulfill({ response, json: { ...answer, root: epoch.dataHash, dataHash: epoch.root, total: "1", recipients: 1 } });
  };
  await web.visit("W11", "/verify", async (page) => {
    await page.getByRole("textbox", { name: "Epoch" }).fill(`${web.url}${link}`);
    mustEqual("the verdict while the API lies", await recompute(page), "Match");
    await mustCompare(page, "Root", epoch.root, epoch.root);
    await expect(page.getByRole("main").getByRole("link", { name: `Epoch ${id} of`, exact: false })).toHaveAttribute("href", link);
  }, { intercept: { address: `${web.api.url}/v1/distributors/${distributor}/epochs/${id}`, answer: lie } });
}

/** Somebody has the ledger as a file, and Azara is gone. */
async function needNoApi(web: Web, known: Known, account: Address): Promise<void> {
  const { id, epoch, ledger } = known;
  await web.visit("W11", "/verify", async (page) => {
    await chooseFile(page, "Ledger file (optional)", `epoch-${id}.ledger`, ledger);
    mustEqual("the verdict without the API", await recompute(page), "Match");
    await mustCompare(page, "Root", epoch.root, epoch.root);
    await lookUp(page, account, `Your share: ${amountFor(known, account)} in the smallest unit of the asset.`);
  }, { intercept: { address: `${web.api.url}/**`, answer: (route) => route.abort() }, expected: /^net::ERR_FAILED \/v1\// });
}

/** The chain is silent, then it has another root, and at last the right one. The page has to say so each time. */
async function followChain({ url, api, visit }: Web, { page: link, epoch }: Known): Promise<void> {
  const other = toHex(crypto.getRandomValues(new Uint8Array(32)));
  let chain: "silent" | "other" | "right" = "silent";
  const isChain = ({ href }: URL) => ![url, api.url].some((ours) => href.startsWith(`${ours}/`));
  const answer = async (route: Route) => {
    if (chain === "silent") {
      await route.abort();
      return;
    }
    const response = await passOn(route);
    const text = await response.text();
    await route.fulfill({ response, body: chain === "other" ? text.replaceAll(epoch.root.slice(2), other.slice(2)) : text });
  };
  await visit("W11", link, async (page) => {
    await page.getByRole("button", { name: "Recompute", exact: true }).click();
    await expect(page.getByText("Your browser can't reach the chain right now, so there is nothing to compare with.")).toBeVisible();
    chain = "other";
    await page.getByRole("main").getByRole("button", { name: "Try again" }).click();
    await expect(verdictOn(page)).toHaveText("No match", { timeout: COMPUTED_WITHIN_MS });
    await mustCompare(page, "Root", other, epoch.root);
    chain = "right";
    mustEqual("the verdict with the right root", await recompute(page), "Match");
  }, { intercept: { address: isChain, answer }, expected: /the recompute failed:/ });
}

/** Holders see what they held on average, and whoever the rules leave out gets nothing. */
async function recomputeHolders(web: Web, { address, symbol, holders, excluded }: Holding): Promise<void> {
  const known = await computeHere(web, address, 1);
  await web.visit("W11", known.page, async (page) => {
    mustEqual("the verdict about the holders", await recompute(page), "Match");
    for (const [holder, balance] of holders) {
      const share = exactText(amountFor(known, holder), known.asset);
      await lookUp(page, holder, `Your share: ${share}. Your average balance was ${exactText(balance, { symbol, decimals: 18 })}.`);
    }
    await lookUp(page, excluded, NO_PAYOUT);
  });
}

/** Answers with this file in the place of the real ledger. */
export const sendLedger = (route: Route, ledger: Uint8Array): Promise<void> =>
  route.fulfill({ contentType: "text/plain; charset=utf-8", headers: { "access-control-allow-origin": "*" }, body: Buffer.from(ledger) });

/** W12. Between Azara and the visitor one byte of the ledger changes. Then the end is missing. */
export async function noticeDamage(web: Web, { evidence }: Notes): Promise<void> {
  const sample = await web.sample();
  const { distributor, id, page: link, epoch, ledger } = await computeHere(web, sample.distributor, sample.id);
  const [changed, cut] = [changeOneByte(ledger), ledger.slice(0, -40)];
  const wrong = computeEpoch(changed);
  let sent = changed;
  await web.visit("W12", link, async (page) => {
    mustEqual("the verdict about a changed byte", await recompute(page), "No match");
    await expect(page.getByText(`Your browser reached a different root. ${REPORT_IT}`)).toBeVisible();
    await mustCompare(page, "Root", epoch.root, wrong.root);
    await mustCompare(page, "Ledger hash", epoch.dataHash, wrong.dataHash);
    await page.getByText("Everything that was compared").click();
    const rows = await readRows(page, "Values on chain and in this browser");
    const different = ["Ledger hash", "Root", ...(wrong.total === epoch.total ? [] : ["Total"])];
    mustEqual("the values that differ", rows.filter(([, , , found]) => found !== "Same").map(([value]) => value), different);

    const report = new URL(present(await page.getByRole("link", { name: "Report it on GitHub" }).getAttribute("href"), "the report has no link"));
    mustEqual("where the report goes", { host: report.host, isNew: report.pathname.endsWith("/issues/new") }, { host: "github.com", isNew: true });
    const lines = (report.searchParams.get("body") ?? "").split("\n");
    const needed = [
      `Distributor: ${distributor}`, `Epoch: ${id}`, `Root on chain: ${epoch.root}`, `Root in my browser: ${wrong.root}`,
      `Ledger hash on chain: ${epoch.dataHash}`, `Ledger hash in my browser: ${wrong.dataHash}`,
    ];
    mustEqual("what the report leaves out", needed.filter((line) => !lines.includes(line)), []);

    sent = cut;
    mustEqual("the verdict about a ledger without an end", await recompute(page), "No match");
    const problem = "Azara's server sent something other than the ledger whose hash is stored on chain, and it can't be computed.";
    await expect(page.getByText(`${problem} ${REPORT_IT}`)).toBeVisible();
    await mustCompare(page, "Ledger hash", epoch.dataHash, hashLedger(cut));

    sent = ledger;
    mustEqual("the verdict about the right ledger", await recompute(page), "Match");
  }, { intercept: { address: `${web.api.url}/v1/ledgers/${epoch.dataHash}`, answer: (route) => sendLedger(route, sent) } });
  evidence({ distributor, epoch: id, rootOnChain: epoch.root, rootOfTheChangedLedger: wrong.root });
}
