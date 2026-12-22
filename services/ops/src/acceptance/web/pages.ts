// What people do on every page, by the words and roles that they and their screen readers find.
import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { formatAmount } from "@azara/protocol";
import { z } from "zod";
import { must } from "../check.ts";
import { WALLET_NAME } from "./wallet.ts";

/** More than any page has between two things that belong together. */
const MOST_STOPS = 150;

type Unit = { symbol: string; decimals: number };

/** An amount as the site writes it out, for example `4,321.987654 StagingUSD`. */
export function exactText(amount: bigint, { symbol, decimals }: Unit): string {
  const [whole = "", fraction] = formatAmount(amount, decimals).split(".");
  const digits = whole.replace(/\B(?=(\d{3})+$)/g, ",");
  return `${fraction === undefined ? digits : `${digits}.${fraction}`} ${symbol}`;
}

/** The part of the page that a heading stands for. */
export const sectionOf = (page: Page, heading: string): Locator =>
  page.locator("section").filter({ has: page.getByRole("heading", { name: heading, exact: true }) }).last();

/** Every amount in this part of the page with all of its digits, in the order of the page. */
export async function readAmounts(place: Locator): Promise<string[]> {
  const spans = await place.locator("span").evaluateAll((elements: Span[]) =>
    elements.filter((span) => span.title !== "" || (span.childElementCount === 0 && span.closest("[title]") === null)).map((span) => span.title || span.textContent));
  return spans.map((text) => text.replaceAll("\u00a0", " ").trim()).filter((text) => /^[\d.,]+ \S/.test(text));
}
type Span = { title: string; textContent: string; childElementCount: number; closest: (selector: string) => unknown };

/** Opens the dialog in the header and picks the wallet of the suite. */
export async function connect(page: Page): Promise<void> {
  await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
  await chooseWallet(page);
}

/** For a dialog that is open already. */
export async function chooseWallet(page: Page): Promise<void> {
  await page.getByRole("dialog", { name: "Connect a wallet" }).getByRole("button", { name: WALLET_NAME }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
}

const OUTLINE = z.object({ hasOutline: z.boolean(), what: z.string() });
/** Runs in the page: whether somebody can see where the focus is. */
const LOOK_AT_FOCUS = `(() => {
  const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(document.activeElement);
  return { hasOutline: (outlineStyle !== "none" && parseFloat(outlineWidth) > 0) || boxShadow !== "none", what: document.activeElement.outerHTML.slice(0, 200) };
})()`;

/** Presses Tab until this has the focus, as somebody without a mouse has to. */
export async function tabTo(page: Page, target: Locator, what: string): Promise<void> {
  await target.waitFor();
  for (let presses = 0; presses < MOST_STOPS; presses++) {
    if ((await target.and(page.locator(":focus")).count()) > 0) {
      const { hasOutline, what: element } = OUTLINE.parse(await page.evaluate(LOOK_AT_FOCUS));
      must(hasOutline, `nobody can see that ${what} has the focus: ${element}`);
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error(`the Tab key never reaches ${what}`);
}
