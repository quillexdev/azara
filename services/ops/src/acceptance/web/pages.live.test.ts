// What the flows use on every page, on small pages that are built like those of the site.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { toHex } from "viem";
import type { TransactionReceipt } from "viem";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { findOverflow, findViolations, lookAround, takePictures } from "./look.ts";
import { mustExplain, readAmounts, readRows, rowsOf, sectionOf, sendBy, tabTo, untilShown } from "./pages.ts";

let browser: Browser;
let folder: string;

beforeAll(async () => {
  browser = await chromium.launch();
  folder = mkdtempSync(path.join(tmpdir(), "azara-pages-"));
});
afterAll(async () => {
  await browser.close();
  rmSync(folder, { recursive: true });
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function show(body: string, use: (page: Page) => Promise<void>, head = ""): Promise<void> {
  // Axe opens a page of its own next to it, which it only can in a context like this.
  const context = await browser.newContext({ viewport: { width: 360, height: 640 } });
  try {
    const page = await context.newPage();
    await page.setContent(`<!DOCTYPE html><html lang="en"><head><title>Azara</title>${head}</head><body><main><h1>Azara</h1>${body}</main></body></html>`);
    await use(page);
  } finally {
    await context.close();
  }
}

it("reads the rows of a table, and the exact amounts in it", async () => {
  const cell = (label: string, content: string) => `<td role="cell"><span aria-hidden="true">${label}</span><div>${content}</div></td>`;
  await show(`
    <section><h2>Funds</h2><table role="table"><caption>Claimed</caption>
      <tr role="row"><th role="columnheader">Distributor</th><th role="columnheader">Amount</th></tr>
      <tr role="row">${cell("Distributor", "<a href='/'><b>Rose</b><br>\n  0x52fa…9ac4</a>")}${cell("Amount", "<span title='1,234.567891 ETH'>1,234.56<span>…</span></span>")}</tr>
      <tr role="row">${cell("Distributor", "Fig")}${cell("Amount", "<span>3&nbsp;ETH</span> <span>12.5%</span>")}</tr>
    </table></section>
    <section><h2>Funds so far</h2><span>7 ETH</span></section>`, async (page) => {
    expect(await readRows(page, "Claimed")).toEqual([["Rose 0x52fa…9ac4", "1,234.56…"], ["Fig", "3 ETH 12.5%"]]);
    expect(await rowsOf(page, "Claimed").count()).toBe(2);
    expect(await readRows(page, "Claim")).toEqual([]);
    expect(await readAmounts(sectionOf(page, "Funds"))).toEqual(["1,234.567891 ETH", "3 ETH"]);
  });
});

it("walks to a button with the Tab key, if somebody can see where they are", async () => {
  const buttons = "<button>One</button><button tabindex='-1'>Two</button><button>Three</button>";
  await show(buttons, async (page) => {
    await tabTo(page, page.getByRole("button", { name: "Three" }), "the third one");
    expect(await page.locator(":focus").innerText()).toBe("Three");
    await expect(tabTo(page, page.getByRole("button", { name: "Two" }), "the second one")).rejects.toThrow("the Tab key never reaches the second one");
  });
  await show(buttons, async (page) => {
    await expect(tabTo(page, page.getByRole("button", { name: "Three" }), "the third one")).rejects.toThrow("nobody can see that the third one has the focus");
  }, "<style>:focus { outline: none; }</style>");
});

it("wants a mistake to be named where it is", async () => {
  const field = (attributes: string) => `<label for="a">Owner</label><input id="a" ${attributes}><p id="a-error">Enter an address.</p><p id="a-help">Only this one.</p>`;
  const owner = (page: Page) => page.getByLabel("Owner");
  await show(field(`autofocus aria-invalid="true" aria-describedby="a-error a-help"`), async (page) => {
    await owner(page).focus();
    await mustExplain(page, owner(page), "Enter an address.");
    await expect(mustExplain(page, owner(page), "This address has a typo.")).rejects.toThrow(`with "Enter an address. Only this one." and not with "This address has a typo."`);
  });
  // The words are there, but only for somebody who sees them.
  await show(field(`aria-invalid="true"`), async (page) => {
    await owner(page).focus();
    await expect(mustExplain(page, owner(page), "Enter an address.")).rejects.toThrow(`with "" and not with`);
  });
  // Radio buttons are explained by their group.
  await show(`<fieldset aria-describedby="why"><legend>Who?</legend><label><input type="radio" aria-invalid="true"> Holders</label><p id="why">Choose who gets paid.</p></fieldset>`, async (page) => {
    await page.getByRole("radio").focus();
    await mustExplain(page, page.getByRole("radio"), "Choose who gets paid.");
  });
});

it("waits for news on an open page, and says in the end what it has shown instead", async () => {
  await show(`<p>Rose</p><script>setTimeout(() => { document.querySelector("p").textContent = "Fig"; }, 700)</script>`, async (page) => {
    const read = () => page.locator("p").innerText();
    await untilShown(page, "the name", read, "Fig");
    // It has begun so long ago that nobody waits any more.
    vi.spyOn(Date, "now").mockReturnValueOnce(0);
    await expect(untilShown(page, "the name", read, "Rose")).rejects.toThrow("the name is 'Fig', not 'Rose'");
  });
});

it("takes no older message for the end of a new transaction", async () => {
  const receipt = { transactionHash: toHex(7n) } as TransactionReceipt;
  const wallet = { receipt: () => Promise.resolve(receipt) };
  await show(`<button onclick="window.wasThere = document.querySelector('p') !== null; document.body.insertAdjacentHTML('beforeend', '<p>Sent 2 ETH</p>')">Send</button>
    <p>Sent 2 ETH</p><script>setTimeout(() => document.querySelector("p").remove(), 700)</script>`, async (page) => {
    expect(await sendBy(page, page.getByRole("button", { name: "Send" }), wallet, /^Sent/)).toBe(receipt);
    expect(await page.evaluate("window.wasThere")).toBe(false);
  });
});

it("finds what makes a page too wide, and the rules that it breaks", async () => {
  await show("<p>Short</p>", async (page) => {
    expect(await findOverflow(page)).toEqual([]);
    expect(await findViolations(page)).toEqual([]);
  });
  await show(`<p style="width: 500px" id="wide">Long</p><img src="data:,">`, async (page) => {
    expect(await findOverflow(page)).toEqual([expect.stringContaining("of 360"), expect.stringContaining("id=\"wide\"")]);
    expect(await findViolations(page)).toEqual([expect.stringMatching(/^image-alt \(critical\): .+, 1 times, first <img/)]);

    const views: string[] = [];
    const { overflow, violations } = await lookAround(page, "terms", (view) => Promise.resolve(void views.push(view)));
    expect(views).toEqual(["light", "dark"].flatMap((theme) => [360, 768, 1_280, 1_920].map((width) => `terms-${width}-${theme}`)));
    expect(overflow).toEqual([expect.stringMatching(/^terms-360-light: /), expect.stringMatching(/^terms-360-dark: /)]);
    expect(violations).toEqual([expect.stringMatching(/^image-alt .+, on terms-360-light terms-1280-light terms-360-dark terms-1280-dark$/)]);
  });
});

it("takes a long page in parts", async () => {
  await show(`<div style="height: 5000px">Long</div>`, async (page) => {
    const names = await takePictures(page, folder, "terms-360-light");
    expect(names).toEqual(["terms-360-light-1.png", "terms-360-light-2.png", "terms-360-light-3.png"]);
    expect(names.map((name) => existsSync(path.join(folder, name)))).toEqual([true, true, true]);
    expect(await takePictures(page, folder, "wallet-360-light", true)).toEqual(["wallet-360-light.png"]);
  });
});
