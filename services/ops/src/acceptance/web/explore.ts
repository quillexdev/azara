// W3: the directory of all distributors, searched as people do who know a name, a token or an address.
import type { Page } from "@playwright/test";
import { parseAmount } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorsResponse } from "@azara/protocol/api";
import type { DistributorSummary } from "@azara/protocol/api";
import { must, mustEqual, present } from "../check.ts";
import type { Notes } from "../runner.ts";
import { expect, readAmounts, readRows, rowsOf, shortAddress, untilShown } from "./pages.ts";
import type { Web } from "./shared.ts";

const TABLE = "Distributors";
/** Every sign that means something to a browser, a database or a link. */
const NOWHERE_TO_FIND = `<b>100%_&"'\\?#+</b>`;

const searchForm = (page: Page) => page.getByRole("search", { name: "Distributors" });
const searchField = (page: Page) => searchForm(page).getByRole("searchbox", { name: "Name, token symbol or address" });
const namesOf = async (page: Page) => (await readRows(page, TABLE)).map(([name]) => name);

async function search(page: Page, change: { q?: string; asset?: string; order?: string }): Promise<void> {
  const form = searchForm(page);
  if (change.q !== undefined) await searchField(page).fill(change.q);
  if (change.asset !== undefined) await form.getByLabel("Asset").selectOption({ label: change.asset });
  if (change.order !== undefined) await form.getByLabel("Order").selectOption({ label: change.order });
  await form.getByRole("button", { name: "Search" }).click();
}

/** W3 */
export async function findDistributors(web: Web, { evidence }: Notes): Promise<void> {
  const { lab, api } = web;
  if (lab !== null) await findOwn(web);
  // The newest one may get its name right now, because other flows have only just created it.
  const settled = lab === null ? "" : `?q=${(await lab.payday()).ether.address}`;
  const { items: [known] } = await api.get(`/v1/distributors${settled}`, distributorsResponse);
  await web.visit("W3", "/explore", async (page) => {
    if (known === undefined) await meetEmpty(page);
    else await findKnown(page, known);
    await search(page, { q: NOWHERE_TO_FIND, asset: "All assets" });
    await expect(page.getByText(`Nothing matches "${NOWHERE_TO_FIND}".`)).toBeVisible();
    await expect(page.getByText("Search by name, token symbol or address.")).toBeVisible();
    await page.getByRole("link", { name: "Show all distributors" }).click();
    await expect(searchField(page)).toHaveValue("");
  });
  evidence({ lookedFor: known?.address ?? "nothing, because the list is still empty" });
}

async function meetEmpty(page: Page): Promise<void> {
  await expect(page.getByText("No distributors yet.")).toBeVisible();
  await expect(page.getByText("The first one will appear here as soon as it's created.")).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "Create a distributor" })).toHaveAttribute("href", "/create");
}

/** Works with whatever is listed. */
async function findKnown(page: Page, { address, name, asset }: DistributorSummary): Promise<void> {
  const shown = name === null ? shortAddress(address) : `${name} ${shortAddress(address)}`;
  await search(page, { q: address.slice(0, 12).toUpperCase().replace("X", "x"), asset: asset.symbol });
  await untilShown(page, "what the start of an address finds", () => namesOf(page), [shown]);
  await expect(rowsOf(page, TABLE).getByRole("link").first()).toHaveAttribute("href", `/d/${address}`);

  // Amounts of one asset can be compared.
  await search(page, { q: "", order: "Most claimed" });
  await expect(page).toHaveURL(`/explore?asset=${asset.address}&sort=claimed`);
  const rows = await rowsOf(page, TABLE).all();
  const claimed = await Promise.all(rows.map(async (row) => {
    const [amount = ""] = await readAmounts(row.getByRole("cell").nth(3));
    return parseAmount(present(amount.split(" ")[0], "a row has no amount").replaceAll(",", ""), asset.decimals);
  }));
  must(claimed.every((amount, i) => i === 0 || amount <= (claimed[i - 1] ?? 0n)), `the list is not in order: ${claimed.join(", ")}`);
}

/** The suite knows everything about its own distributors, so it can check every word about them. */
async function findOwn(web: Web): Promise<void> {
  const { lab } = web;
  const { payday, holding, dollar } = present(lab, "nothing was created");
  const [{ ether, dollars }, { address: held, name: heldName, symbol }] = await Promise.all([payday(), holding()]);
  const nameOf = (name: string, address: Address) => `${name} ${shortAddress(address)}`;
  await web.visit("W3", "/explore", async (page) => {
    // The newest comes first, but nobody knows which of the two that is.
    const both = [nameOf(ether.name, ether.address), nameOf(dollars.name, dollars.address)].sort();
    await search(page, { q: ether.name.toUpperCase() });
    await untilShown(page, "what a name finds, in whatever letters", async () => (await namesOf(page)).sort(), both);
    await search(page, { asset: dollar.symbol });
    await untilShown(page, "what the asset leaves", () => namesOf(page), [nameOf(dollars.name, dollars.address)]);
    const [row = []] = await readRows(page, TABLE);
    mustEqual("what the row says", [row[1], row[2], row[4]], [dollar.symbol, "Fixed list", "Epoch 1 Open"]);

    const link = page.url();
    await page.reload();
    mustEqual("the link after a reload", page.url(), link);
    await expect(searchField(page)).toHaveValue(ether.name.toUpperCase());
    await expect(searchForm(page).getByLabel("Asset").locator("option:checked")).toHaveText(dollar.symbol);
    mustEqual("the rows after a reload", await namesOf(page), [nameOf(dollars.name, dollars.address)]);
    await page.goBack();
    await expect(searchForm(page).getByLabel("Asset").locator("option:checked")).toHaveText("All assets");
    await untilShown(page, "the rows after going back", async () => (await namesOf(page)).sort(), both);

    // Earlier runs have left others whose holders have a token with the same symbol.
    await search(page, { q: symbol });
    const ownRow = rowsOf(page, TABLE).filter({ hasText: heldName });
    await expect(ownRow.getByRole("cell").nth(2)).toContainText(`Holders of ${symbol}`);
    await ownRow.getByRole("link").first().click();
    await expect(page).toHaveURL(`/d/${held}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(heldName);
  });
}
