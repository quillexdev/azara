// What people do on every page, by the words and roles that they and their screen readers find.
import { isDeepStrictEqual } from "node:util";
import { expect as impatient } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { formatAmount } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { getAddress } from "viem";
import type { TransactionReceipt } from "viem";
import { z } from "zod";
import { must, mustEqual, present } from "../check.ts";
import { PATIENCE_MS } from "./visits.ts";
import { WALLET_NAME } from "./wallet.ts";
import type { BrowserWallet } from "./wallet.ts";

/** Playwright's own gives a page five seconds. On a busy machine, one answer of the API can take longer. */
export const expect = impatient.configure({ timeout: PATIENCE_MS });

/** More than any page has between two things that belong together. */
const MOST_STOPS = 150;
/** From the click to the receipt. */
export const CONFIRMED_WITHIN_MS = 90_000;
/** The API keeps its lists for ten seconds and may show them for a minute more, and open pages ask again every 20. */
const NEWS_WITHIN_MS = 120_000;
const LOOK_AGAIN_MS = 500;

type Unit = { symbol: string; decimals: number };
export const ETH: Unit = { symbol: "ETH", decimals: 18 };

/** An amount as the site writes it out, for example `4,321.987654 StagingUSD`. */
export function exactText(amount: bigint, { symbol, decimals }: Unit): string {
  const [whole = "", fraction] = formatAmount(amount, decimals).split(".");
  const digits = whole.replace(/\B(?=(\d{3})+$)/g, ",");
  return `${fraction === undefined ? digits : `${digits}.${fraction}`} ${symbol}`;
}

const UNITS = [{ unit: "days", seconds: 86_400n }, { unit: "hours", seconds: 3_600n }, { unit: "minutes", seconds: 60n }, { unit: "seconds", seconds: 1n }];

/** A length in the largest unit that fits evenly, as somebody would type it: `2` and `minutes`. */
export function inUnits(length: bigint): { count: string; unit: string } {
  const { unit, seconds } = present(UNITS.find((one) => length % one.seconds === 0n), "a length has no unit");
  return { count: String(length / seconds), unit };
}

/** The same in words: `7 days`, `1 minute`. */
export function lengthText(length: bigint): string {
  const { count, unit } = inUnits(length);
  return `${count} ${count === "1" ? unit.slice(0, -1) : unit}`;
}

/** A time as the site writes it: `3 Dec 2026, 14:00 UTC`. */
export function dateText(at: bigint): string {
  const [, day, month, year, time] = new Date(1_000 * Number(at)).toUTCString().split(" ");
  return `${Number(day)} ${String(month)} ${String(year)}, ${String(time).slice(0, 5)} UTC`;
}

/** A whole text that fits a pattern. Some of its spaces keep a number and its unit on one line, and those are other characters. */
export const sentence = (page: Page, pattern: RegExp): Locator => page.getByText(new RegExp(pattern.source.replaceAll(" ", "\\s")));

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

/** The first four and the last four digits, as the site writes an address in a table. */
export function shortAddress(address: Address): string {
  const whole = getAddress(address);
  return `${whole.slice(0, 6)}…${whole.slice(-4)}`;
}

/** The rows of a table without its head. */
export const rowsOf = (page: Page, table: string): Locator => page.getByRole("table", { name: table, exact: true }).getByRole("row").filter({ has: page.getByRole("cell") });

/** Each row as the words in its cells. The names of the columns that only a phone shows are left out. */
export async function readRows(page: Page, table: string): Promise<string[][]> {
  const cells = rowsOf(page, table);
  return await Promise.all((await cells.all()).map(async (row) =>
    (await row.getByRole("cell").locator("> div").allInnerTexts()).map((text) => text.replaceAll(/\s+/g, " ").trim())));
}

/** Gives a file to a field, without a window of the system. */
export async function chooseFile(page: Page, label: string, name: string, bytes: Uint8Array): Promise<void> {
  await page.getByLabel(label).setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(bytes) });
}

/** Waits until a page shows what it should. It learns of changes on the chain some seconds later. */
export async function untilShown<T>(page: Page, what: string, read: () => Promise<T>, wanted: T): Promise<void> {
  const deadline = Date.now() + NEWS_WITHIN_MS;
  for (;;) {
    const shown = await read();
    if (isDeepStrictEqual(shown, wanted)) return;
    if (Date.now() > deadline) mustEqual(what, shown, wanted);
    await page.waitForTimeout(LOOK_AGAIN_MS);
  }
}

/** After a try to go on with a mistake: its field has the focus, and a screen reader hears what is wrong. */
export async function mustExplain(page: Page, field: Locator, problem: string): Promise<void> {
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toBeFocused();
  // Radio buttons share one explanation, which belongs to their group.
  const about = await field.evaluate((element: Described) => element.closest("[aria-describedby]")?.getAttribute("aria-describedby") ?? "");
  const texts = await Promise.all(about.split(" ").filter((id) => id !== "").map((id) => page.locator(`[id="${id}"]`).innerText()));
  must(texts.includes(problem), `the page explains a mistake with "${texts.join(" ")}" and not with "${problem}"`);
}
type Described = { closest: (selector: string) => { getAttribute: (name: string) => string | null } | null };

/** Presses a button that asks for a transaction. Returns its receipt as soon as the page says these words. */
export async function sendBy(page: Page, button: Locator, wallet: Pick<BrowserWallet, "receipt">, done: string | RegExp): Promise<TransactionReceipt> {
  // They may still be there from the last time.
  await expect(page.getByText(done)).toHaveCount(0);
  await button.click();
  await expect(page.getByText(done)).toBeVisible({ timeout: CONFIRMED_WITHIN_MS });
  return await wallet.receipt();
}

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
