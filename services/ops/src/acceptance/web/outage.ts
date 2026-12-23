// W14: Azara's API is gone, but the site, the chain and everybody's money are still there. The pages
// have to say so and to go on by themselves, and what only needs the chain has to keep working.
import type { Page } from "@playwright/test";
import { readEpoch } from "@azara/chain/distributor";
import type { Address } from "@azara/protocol";
import { distributorResponse } from "@azara/protocol/api";
import { mustEqual } from "../check.ts";
import { fixedRules, HOUR, publishRules, startPaying } from "../distributors.ts";
import { NOWHERE } from "../runner.ts";
import type { Notes } from "../runner.ts";
import { readNow } from "../wallets.ts";
import { claimAll, mustOffer, mustPay } from "./claims.ts";
import { connect, expect, rowsOf, sectionOf, sendBy } from "./pages.ts";
import { recompute } from "./recompute.ts";
import { labOf, newAddress, walletOf } from "./shared.ts";
import type { Lab, Web } from "./shared.ts";
import type { VisitOptions } from "./visits.ts";
import { BrowserWallet } from "./wallet.ts";
import { answerTo, create, fieldOf, goOn, NOT_READ_YET, PROMISES, QUESTIONS } from "./wizard.ts";

const CANNOT_LOAD = "We can't load this right now. Your funds aren't affected.";
/** A page asks several times before it gives up, and waits some seconds for each answer. */
const GIVEN_UP_WITHIN_MS = 90_000;
/** The status page trusts its last answer for two minutes. */
const LOST_WITHIN_MS = 240_000;
const NO_ANSWER = /^(net::ERR_FAILED \/v1\/|console: the recompute failed:)/;

/** What the API does. While it is silent, a request stays open until somebody gives up. */
type Api = { is: "gone" | "silent" | "back" };

/** Stands between one browser and the API. */
export const between = ({ api: { url } }: Web, api: Api): Pick<VisitOptions, "prepare" | "expected"> => ({
  prepare: (context) => context.route(`${url}/**`, async (route) => {
    if (api.is === "gone") await route.abort();
    else if (api.is === "back") await route.continue();
  }),
  expected: NO_ANSWER,
});

/** The page says what is going on. It also shows what it has to as soon as the API is back. */
async function mustRecover(page: Page, api: Api): Promise<void> {
  const alert = page.getByRole("alert").filter({ hasText: CANNOT_LOAD });
  await expect(alert).toBeVisible({ timeout: GIVEN_UP_WITHIN_MS });
  api.is = "back";
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(alert).toBeHidden();
}

/** W14 */
export async function surviveOutage(web: Web, notes: Notes): Promise<void> {
  const lab = labOf(web);
  const [created, stopped] = await Promise.all([
    createWithoutApi(web, lab, notes), stopWithoutApi(web, lab, notes), claimWithoutApi(web, lab, notes), readWithoutApi(web, lab), watchStatus(web),
  ]);
  notes.evidence({ created, stopped });
}

/** Pages that only show something. */
async function readWithoutApi(web: Web, lab: Lab): Promise<void> {
  const { distributor, id, account } = await web.sample();
  const [claims, epoch, own]: [Api, Api, Api] = [{ is: "silent" }, { is: "gone" }, { is: "gone" }];
  const wallet = walletOf(lab, lab.nextIssuer());
  // The server of the site knows whose payouts a link is about, but not which wallet is connected.
  const recipient = new BrowserWallet({ wallet: lab.nextIssuer(), client: lab.client, chainId: lab.config.chainId, address: account });
  await Promise.all([
    web.visit("W14", "/claim", async (page) => {
      await connect(page);
      await mustRecover(page, claims);
      await expect(rowsOf(page, "Ready to claim").first()).toBeVisible();
    }, { wallet: recipient, ...between(web, claims) }),
    web.visit("W14", `/d/${distributor}/epochs/${id}`, async (page) => {
      await page.getByRole("button", { name: "Recompute", exact: true }).click();
      await mustRecover(page, epoch);
      mustEqual("the verdict once the API is back", await recompute(page), "Match");
    }, between(web, epoch)),
    web.visit("W14", "/manage", async (page) => {
      await connect(page);
      await mustRecover(page, own);
      await expect(rowsOf(page, "Your distributors").first()).toBeVisible();
    }, { wallet, ...between(web, own) }),
  ]);
}

/** Nobody may read on this page that everything works while nobody answers. */
async function watchStatus(web: Web): Promise<void> {
  const api: Api = { is: "back" };
  await web.visit("W14", "/status", async (page) => {
    await expect(page.getByText("This page refreshes by itself.")).toBeVisible();
    api.is = "gone";
    await expect(page.getByText(/^No answer just now\. This is from .+ UTC\.$/)).toBeVisible({ timeout: GIVEN_UP_WITHIN_MS });
    await expect(page.getByText("Azara's server isn't answering.")).toBeVisible({ timeout: LOST_WITHIN_MS });
    await expect(page.getByText(CANNOT_LOAD)).toBeVisible();
    api.is = "back";
    await expect(page.getByText("This page refreshes by itself.")).toBeVisible({ timeout: GIVEN_UP_WITHIN_MS });
    await expect(page.getByText("Azara's server isn't answering.")).toHaveCount(0);
  }, between(web, api));
}

/** Everything that a claim needs is on the page already, or on the chain. */
async function claimWithoutApi(web: Web, lab: Lab, { transaction }: Notes): Promise<void> {
  const { wallet, ...due } = await lab.nextVisitor();
  await lab.giveGas(wallet.address);
  const own = walletOf(lab, wallet);
  const api: Api = { is: "back" };
  await web.visit("W14", "/claim", async (page) => {
    await connect(page);
    await mustOffer(page, lab, due);
    api.is = "gone";
    const receipt = await claimAll(page, own);
    transaction(receipt.transactionHash);
    await mustPay(lab, wallet.address, receipt, due);
    await expect(rowsOf(page, "Claimed")).toHaveCount(2);
  }, { wallet: own, ...between(web, api) });
}

/** The rules have to be public before the contract exists. So nothing is sent, and no entry gets lost. */
async function createWithoutApi(web: Web, lab: Lab, notes: Notes): Promise<Address> {
  const { token } = await lab.holding();
  const wallet = walletOf(lab, lab.nextIssuer());
  const api: Api = { is: "gone" };
  const address = await web.visit("W14", "/create", async (page) => {
    await answerTo(page, QUESTIONS.asset, "ETH").check();
    await goOn(page, 1);
    await answerTo(page, QUESTIONS.recipients, "Token holders").check();
    await fieldOf(page, "Token address").fill(token);
    await mustRecover(page, api);
    await expect(fieldOf(page, "More addresses to exclude")).toBeVisible();
    for (const step of [2, 3, 4]) await goOn(page, step);
    await connect(page);
    for (const promise of PROMISES) await page.getByRole("checkbox", { name: promise }).check();
    api.is = "gone";
    await page.getByRole("button", { name: "Create distributor" }).click();
    await expect(page.getByRole("main").getByText(CANNOT_LOAD)).toBeVisible();
    mustEqual("what the wallet was asked for", wallet.asked, ["eth_requestAccounts"]);
    api.is = "back";
    return (await create(page, lab, wallet, notes)).address;
  }, { wallet, ...between(web, api), expected: new RegExp(`${NO_ANSWER.source}|${NOT_READ_YET.source}`) });
  const rules = await lab.api.until(`/v1/distributors/${address}`, distributorResponse, "the rules are public", ({ policy }) => policy);
  mustEqual("whose holders get paid", rules.mode === "holders-twab" && rules.token, token);
  return address;
}

/** The right to stop an epoch must not depend on Azara. The page takes everything for it from the chain. */
async function stopWithoutApi(web: Web, lab: Lab, { transaction }: Notes): Promise<Address> {
  const policyHash = await publishRules(lab, fixedRules(lab, [{ account: newAddress(), share: 1n }]));
  const { address, issuer } = await startPaying(lab, NOWHERE, policyHash, { reviewPeriod: HOUR });
  await lab.watch.until(address, "epoch 1 is in review", ({ last }) => last?.status === "Review");
  const wallet = walletOf(lab, issuer);
  await web.visit("W14", `/manage/${address}`, async (page) => {
    await connect(page);
    await sectionOf(page, "Latest epoch").getByRole("button", { name: "Stop this epoch" }).click();
    const stop = page.getByRole("dialog", { name: "Stop epoch 1?" }).getByRole("button", { name: "Stop this epoch" });
    transaction((await sendBy(page, stop, wallet, "Epoch 1 stopped")).transactionHash);
  }, { wallet, ...between(web, { is: "gone" }) });
  mustEqual("the status of the stopped epoch", (await readNow(lab.link, (block) => readEpoch(lab.client, address, 1n, block)))?.status, "Cancelled");
  return address;
}
