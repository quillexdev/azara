// W17: a claim and a new distributor without a mouse. Every step goes to where the focus is, never
// to an element that a script has picked, so whatever the keys can't reach can't be used here either.
import type { Locator, Page } from "@playwright/test";
import { formatAmount, hashPolicy, ZERO_ADDRESS } from "@azara/protocol";
import { mustEqual } from "../check.ts";
import { fixedRules, MIN_POOL } from "../distributors.ts";
import type { Notes } from "../runner.ts";
import { mustOffer, mustPay } from "./claims.ts";
import { CONFIRMED_WITHIN_MS, ETH, expect, rowsOf, tabTo } from "./pages.ts";
import { labOf, newAddress, walletOf } from "./shared.ts";
import type { Lab, Web } from "./shared.ts";
import { WALLET_NAME } from "./wallet.ts";
import { answerTo, fieldOf, NOT_READ_YET, PROMISES, QUESTIONS, readTerms, stepHeading, untilCreated } from "./wizard.ts";

/** W17 */
export async function useKeyboardAlone(web: Web, notes: Notes): Promise<void> {
  const lab = labOf(web);
  await Promise.all([claimByKeyboard(web, lab, notes), createByKeyboard(web, lab, notes)]);
}

/** Goes to a button and presses it. One that is still busy would ignore that. */
async function press(page: Page, button: Locator, what: string): Promise<void> {
  await tabTo(page, button, what);
  await expect(button).toBeEnabled();
  await page.keyboard.press("Enter");
}

/** The dialog takes the focus, keeps it, and gives it back. */
async function connectByKeyboard(page: Page): Promise<void> {
  const opener = page.getByRole("banner").getByRole("button", { name: "Connect wallet" });
  await press(page, opener, "the button that connects a wallet");
  const dialog = page.getByRole("dialog", { name: "Connect a wallet" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await page.keyboard.press("Enter");
  await press(page, dialog.getByRole("button", { name: WALLET_NAME }), "the wallet in the dialog");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("banner").getByRole("button", { name: /^Your wallet/ })).toBeFocused();
}

async function claimByKeyboard(web: Web, lab: Lab, { evidence, transaction }: Notes): Promise<void> {
  const { wallet, ...due } = await lab.nextVisitor();
  await lab.giveGas(wallet.address);
  const own = walletOf(lab, wallet);
  await web.visit("W17", "/claim", async (page) => {
    // The first key press offers a way past the menus.
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("main").locator(":focus")).toHaveCount(1);
    await connectByKeyboard(page);
    await mustOffer(page, lab, due);
    await press(page, page.getByRole("main").getByRole("button", { name: /^Claim all/ }), "the button that claims");
    await expect(page.getByRole("main").getByText("Confirmed")).toBeVisible({ timeout: CONFIRMED_WITHIN_MS });
    const receipt = await own.receipt();
    transaction(receipt.transactionHash);
    await mustPay(lab, wallet.address, receipt, due);
    await expect(rowsOf(page, "Claimed")).toHaveCount(2);
  }, { wallet: own });
  evidence({ claimedBy: wallet.address });
}

async function createByKeyboard(web: Web, lab: Lab, notes: Notes): Promise<void> {
  const wallet = walletOf(lab, lab.nextIssuer());
  const policy = fixedRules(lab, [{ account: newAddress(), share: 3n }, { account: newAddress(), share: 1n }]);
  await web.visit("W17", "/create", async (page) => {
    const { keyboard } = page;
    const goOn = async (step: number) => {
      await press(page, page.getByRole("button", { name: "Continue" }), `the end of step ${step}`);
      await expect(stepHeading(page, step)).toBeFocused();
    };
    /** Goes to the first answer of a question, and from there down to the right one. */
    const choose = async (question: string, answer: string) => {
      const [answers, wanted] = [page.getByRole("group", { name: question }).getByRole("radio"), answerTo(page, question, answer)];
      await tabTo(page, answers.first(), `the question "${question}"`);
      await keyboard.press("Space");
      const count = await answers.count();
      for (let i = 1; i < count && !(await wanted.isChecked()); i++) await keyboard.press("ArrowDown");
      await expect(wanted).toBeChecked();
    };
    const type = async (label: string, text: string) => {
      await tabTo(page, fieldOf(page, label), `the field "${label}"`);
      await keyboard.press("ControlOrMeta+a");
      await keyboard.type(text);
    };

    await choose(QUESTIONS.asset, "ETH");
    await goOn(1);
    await choose(QUESTIONS.recipients, "Fixed list");
    await type("Recipients and shares", policy.shares.map(({ account, share }) => `${account}, ${share}`).join("\n"));
    await goOn(2);
    const period = fieldOf(page, "Period");
    await tabTo(page, period, "the period");
    await keyboard.press("Home");
    const periods = await period.locator("option").count();
    for (let i = 1; i < periods && (await period.inputValue()) !== String(lab.period); i++) await keyboard.press("ArrowDown");
    await expect(period).toHaveValue(String(lab.period));
    await type("Minimum pool", formatAmount(MIN_POOL, ETH.decimals));
    await goOn(3);
    await goOn(4);
    await connectByKeyboard(page);
    for (const promise of PROMISES) {
      await tabTo(page, page.getByRole("checkbox", { name: promise }), `"${promise}"`);
      await keyboard.press("Space");
    }
    await lab.api.bookWrite();
    await press(page, page.getByRole("button", { name: "Create distributor" }), "the last button");
    const { address } = await untilCreated(page, lab, wallet, notes);
    const { owner, asset, policyHash } = await readTerms(lab, address);
    mustEqual("what the contract stores", { owner, asset, policyHash }, { owner: wallet.address, asset: ZERO_ADDRESS, policyHash: hashPolicy(policy) });
    // Whoever reads with their ears hears that it worked.
    await expect(page.getByRole("heading", { level: 1, name: "Your distributor is ready" })).toBeFocused();
  }, { wallet, expected: NOT_READ_YET });
}
