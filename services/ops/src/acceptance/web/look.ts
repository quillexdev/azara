// Looks at a page as a strict visitor would: what makes it scroll sideways, which rules of
// accessibility it breaks, and pictures of all of it for somebody to look at.
import path from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { z } from "zod";
import { expect } from "./pages.ts";

/** Some pages never fall silent, so this is how long to wait for it. */
const SETTLE_MS = 3_000;
/** What a page needs to draw a change. */
const DRAWING_MS = 250;
/** A taller picture gets shrunk by whatever shows it, until nobody can read it. */
const PART_HEIGHT = 2_400;
/** What the site shows in the place of something that is still on its way. */
const PLACEHOLDER = ".animate-pulse:visible";
const RULES = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

const HEIGHT_OF_PAGE = "document.documentElement.scrollHeight";
const FONTS_ARE_HERE = "document.fonts.ready.then(() => true)";
/** Runs in the page: the elements that make it wider than the window. */
const FIND_OVERFLOW = `(() => {
  const { clientWidth, scrollWidth } = document.documentElement;
  if (scrollWidth <= clientWidth) return [];
  const tooWide = [...document.querySelectorAll("body *")].filter((element) => element.getBoundingClientRect().right > clientWidth + 1);
  return [scrollWidth + " px of " + clientWidth, ...tooWide.slice(0, 5).map((element) => element.outerHTML.slice(0, 160))];
})()`;

/** Waits until the page has everything and has drawn it. */
export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle", { timeout: SETTLE_MS }).catch(() => undefined);
  await expect(page.locator(PLACEHOLDER), "parts of the page are still loading").toHaveCount(0);
  await page.waitForTimeout(DRAWING_MS);
  await page.evaluate(FONTS_ARE_HERE);
}

/** What makes the page scroll sideways. Empty when it doesn't. */
export async function findOverflow(page: Page): Promise<string[]> {
  return z.array(z.string()).parse(await page.evaluate(FIND_OVERFLOW));
}

/** The rules that the page breaks, each with the first element that does. */
export async function findViolations(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze();
  return violations.map(({ id, impact, help, nodes }) =>
    `${id} (${impact ?? "unknown"}): ${help}, ${nodes.length} times, first ${nodes[0]?.html.slice(0, 160) ?? "nowhere"}`);
}

/** Saves the whole page, a long one in numbered parts, or only what the window shows. Returns the names of the files. */
export async function takePictures(page: Page, folder: string, name: string, isWindow = false): Promise<string[]> {
  if (isWindow) {
    await page.screenshot({ path: path.join(folder, `${name}.png`) });
    return [`${name}.png`];
  }
  const height = z.number().parse(await page.evaluate(HEIGHT_OF_PAGE));
  const width = page.viewportSize()?.width ?? 0;
  const names: string[] = [];
  for (let y = 0; y < height; y += PART_HEIGHT) {
    const file = height <= PART_HEIGHT ? `${name}.png` : `${name}-${names.length + 1}.png`;
    await page.screenshot({ path: path.join(folder, file), fullPage: true, clip: { x: 0, y, width, height: Math.min(PART_HEIGHT, height - y) } });
    names.push(file);
  }
  return names;
}
