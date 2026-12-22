// W1 to W3: what somebody sees who comes to the site for the first time, without a wallet.
import { isDeepStrictEqual } from "node:util";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { pause } from "@azara/shared";
import { must, mustEqual, present } from "../check.ts";
import type { Notes } from "../runner.ts";
import { createSum } from "./numbers.ts";
import type { Totals } from "./numbers.ts";
import { exactText, readAmounts, sectionOf } from "./pages.ts";
import type { Web } from "./shared.ts";

const STEPS = ["Revenue arrives", "The period closes", "Two engines compute it", "The issuer reviews", "Recipients claim"];
/** Where the buttons and the menus lead. */
const LINKS = {
  main: { "Create a distributor": "/create", "Check my payouts": "/claim", "Open the verifier": "/verify" },
  banner: { "Azara, home": "/", Explore: "/explore", Claim: "/claim", Create: "/create", Docs: "/docs" },
  contentinfo: { Security: "/security", Status: "/status", Verify: "/verify", API: "/docs/api", Terms: "/terms", Privacy: "/privacy" },
} as const;
/** Only code that looks for wallets contains this. */
const WALLET_CODE = "eip6963:requestProvider";
/** The page keeps its numbers for a minute, and the API and the indexer need some seconds as well. */
const NUMBERS_WITHIN_MS = 150_000;
const LOOK_AGAIN_MS = 5_000;

/** W1 */
export async function meetHome({ visit, url }: Web, { evidence }: Notes): Promise<void> {
  const scripts: Promise<string>[] = [];
  const hasWalletCode = async () => (await Promise.all(scripts)).some((code) => code.includes(WALLET_CODE));
  await visit("W1", "/", async (page) => {
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Revenue payouts anyone can recompute.");
    mustEqual("the steps of a payout", await sectionOf(page, "How a payout happens").getByRole("heading", { level: 3 }).allTextContents(), STEPS);
    for (const [part, links] of Object.entries(LINKS) as [keyof typeof LINKS, Record<string, string>][]) {
      for (const [name, target] of Object.entries(links)) {
        await expect(page.getByRole(part).getByRole("link", { name, exact: true })).toHaveAttribute("href", target);
      }
    }
    must(scripts.length > 0, "the page has loaded no script");
    must(!(await hasWalletCode()), "the page loads the code for wallets before anybody asks for it");

    await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect a wallet" });
    await expect(dialog.getByText("No wallet found.")).toBeVisible();
    await expect(dialog.getByText("Install a wallet extension, or open this page in your wallet's browser.")).toBeVisible();
    must(await hasWalletCode(), "the code for wallets is not recognised any more, so the check before shows nothing");
    await dialog.getByRole("button", { name: "Copy link" }).click();
    await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
    mustEqual("the copied link", await page.evaluate("navigator.clipboard.readText()"), `${url}/`);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    evidence({ scripts: scripts.length });
  }, {
    visitor: { permissions: ["clipboard-read", "clipboard-write"] },
    prepare: (context) => {
      context.on("response", (response) => {
        // The page may be gone before the last one has arrived.
        if (response.request().resourceType() === "script") scripts.push(response.text().catch(() => ""));
      });
      return Promise.resolve();
    },
  });
}

/** W2 */
export async function compareNumbers(world: Web, { evidence }: Notes): Promise<void> {
  const { config: { assets }, visit, signal } = world;
  const addUp = createSum(world);
  const deadline = Date.now() + NUMBERS_WITHIN_MS;
  for (;;) {
    const before = await addUp();
    const shown = await visit("W2", "/", readNumbers);
    const after = await addUp();
    const wanted = wordsOf(before);
    // An epoch can open and somebody can claim while the page loads.
    const isQuiet = isDeepStrictEqual(before, after);
    if (isQuiet && isDeepStrictEqual(shown, wanted)) {
      evidence({ onChain: wanted });
      return;
    }
    if (Date.now() > deadline) {
      must(isQuiet, "the numbers on the chain never stood still long enough to compare them");
      mustEqual("the numbers on the home page", shown, wanted);
    }
    await pause(LOOK_AGAIN_MS, signal);
  }

  /** Null when the page has to stay silent about numbers. */
  function wordsOf({ distributors, epochsOpened, claimed }: Totals): Numbers | null {
    if (epochsOpened === 0) return null;
    return {
      Distributors: countText(distributors), "Epochs opened": countText(epochsOpened),
      Claimed: assets.flatMap((asset) => {
        const amount = claimed.get(asset.address);
        return amount === undefined ? [] : [exactText(amount, asset)];
      }),
    };
  }
}

type Numbers = { Distributors: string; "Epochs opened": string; Claimed: string[] };

const countText = (count: number) => String(count).replace(/\B(?=(\d{3})+$)/g, ",");

async function readNumbers(page: Page): Promise<Numbers | null> {
  const section = sectionOf(page, "Live numbers");
  if ((await section.count()) === 0) return null;
  const figure = (label: string) => section.locator("div").filter({ has: page.getByRole("term").filter({ hasText: label }) }).getByRole("definition");
  return {
    Distributors: present(await figure("Distributors").textContent(), "no number of distributors"),
    "Epochs opened": present(await figure("Epochs opened").textContent(), "no number of epochs"),
    Claimed: await readAmounts(figure("Claimed")),
  };
}
