// W13: what an issuer can change, and what nobody else can. After every button the contract has to
// say the same as the page.
import type { Page } from "@playwright/test";
import { readEpoch } from "@azara/chain/distributor";
import { formatAmount, hashPolicy, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, FixedPolicy, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { distributorResponse, epochResponse } from "@azara/protocol/api";
import { encodeFunctionData, getAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { lowercase } from "../../context.ts";
import { must, mustEqual } from "../check.ts";
import { createDistributor, fixedRules, gained, HOUR, mintAbi, publishRules, startPaying, untilProposed } from "../distributors.ts";
import type { Notes } from "../runner.ts";
import { readNow, Wallet } from "../wallets.ts";
import { chooseFile, connect, ETH, exactText, expect, mustExplain, readRows, rowsOf, sectionOf, sendBy, shortAddress, untilShown } from "./pages.ts";
import { labOf, newAddress, walletOf } from "./shared.ts";
import type { Lab, Web } from "./shared.ts";
import type { BrowserWallet } from "./wallet.ts";

const DECLINED = "You declined the request. Nothing was sent.";
const TOKEN = 10n ** 18n;
const NO_HASH: Hex = `0x${"0".repeat(64)}`;

/** W13 */
export async function manageDistributor(web: Web, notes: Notes): Promise<void> {
  const lab = labOf(web);
  const policy = fixedRules(lab, [{ account: newAddress(), share: 2n }, { account: newAddress(), share: 1n }]);
  await publishRules(lab, policy);
  const [stopped, changed] = await Promise.all([stopAndProposeAgain(web, lab, policy, notes), changeEverything(web, lab, policy, notes)]);
  notes.evidence({ stopped, changed });
}

/** The issuer stops an epoch during its review, and asks for it again. */
async function stopAndProposeAgain(web: Web, lab: Lab, policy: FixedPolicy, { transaction }: Notes): Promise<Address> {
  const { api, client, watch } = lab;
  // The review is longer than any run, so nothing opens while somebody still looks.
  const { address, issuer } = await startPaying(lab, { transaction, evidence: () => undefined }, hashPolicy(policy), { reviewPeriod: HOUR });
  const first = await watch.until(address, "epoch 1 is in review", ({ last }) => last?.status === "Review" && last);
  const wallet = walletOf(lab, issuer);
  const returned = `${exactText(first.total, ETH)} returns to the pool.`;
  await web.visit("W13", `/manage/${address}`, async (page) => {
    const section = sectionOf(page, "Latest epoch");
    await connect(page);
    const dialog = page.getByRole("dialog", { name: "Stop epoch 1?" });
    const stop = section.getByRole("button", { name: "Stop this epoch" }).first();
    await stop.click();
    await expect(dialog.getByText(`This cancels epoch 1. Its ${returned} You can propose it again later.`)).toBeVisible();
    // Whoever changes their mind gets out with one key, and nothing has happened.
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(stop).toBeFocused();
    mustEqual("the transactions after closing the dialog", wallet.count, 0);
    await stop.click();
    transaction((await sendBy(page, dialog.getByRole("button", { name: "Stop this epoch" }), wallet, "Epoch 1 stopped")).transactionHash);
    mustEqual("the status of the stopped epoch", (await readNow(lab.link, (block) => readEpoch(client, address, 1n, block)))?.status, "Cancelled");

    await expect(section.getByText("You stopped epoch 1. Azara doesn't propose its period again until you ask for it.")).toBeVisible();
    const again = section.getByRole("button", { name: "Propose again" });
    wallet.isDeclining = true;
    await again.click();
    await expect(section.getByText(DECLINED)).toBeVisible();
    wallet.isDeclining = false;
    await api.bookWrite();
    await again.click();
    await expect(page.getByText("Azara will propose the period again")).toBeVisible();
  }, { wallet });
  const { cancelledBy } = await api.get(`/v1/distributors/${address}/epochs/1`, epochResponse);
  const second = await untilProposed(lab, address, 2n);
  mustEqual("the epoch that comes instead", { cancelledBy, periodStart: second.periodStart }, { cancelledBy: "issuer", periodStart: first.periodStart });
  await web.visit("W13", `/manage/${address}`, async (page) => {
    await connect(page);
    await expect(sectionOf(page, "Latest epoch").getByText(/^Epoch 2 pays out /)).toBeVisible();
  }, { wallet });
  return address;
}

/** Everything that somebody can change, as the contract has it. */
function readRights({ client, link }: Lab, address: Address) {
  return readNow(link, async (blockNumber) => {
    const read = { abi: distributorAbi, address, blockNumber } as const;
    const [owner, nextOwner, publisher, attester, policyHash, [nextPolicy], [nextPublisher, nextAttester]] = await Promise.all([
      client.readContract({ ...read, functionName: "owner" }), client.readContract({ ...read, functionName: "pendingOwner" }),
      client.readContract({ ...read, functionName: "publisher" }), client.readContract({ ...read, functionName: "attester" }),
      client.readContract({ ...read, functionName: "policyHash" }), client.readContract({ ...read, functionName: "pendingPolicy" }),
      client.readContract({ ...read, functionName: "pendingRoles" }),
    ]);
    return {
      owner: lowercase(owner), nextOwner: lowercase(nextOwner), publisher: lowercase(publisher), attester: lowercase(attester),
      policyHash, nextPolicy, nextPublisher: lowercase(nextPublisher), nextAttester: lowercase(nextAttester),
    };
  });
}

/** One distributor goes through every change that there is. Its first period only starts in an hour, so Azara leaves it alone. */
async function changeEverything(web: Web, lab: Lab, policy: FixedPolicy, { transaction }: Notes): Promise<Address> {
  const { client, operators } = lab;
  const issuer = lab.nextIssuer();
  const policyHash = hashPolicy(policy);
  const { address } = await createDistributor(lab, { transaction, evidence: () => undefined }, {
    issuer, policyHash, startAt: (await client.getBlock()).timestamp + HOUR,
  });
  const heir = new Wallet(privateKeyToAccount(generatePrivateKey()), lab.link);
  await lab.giveGas(heir.address);
  const untouched = {
    owner: issuer.address, nextOwner: ZERO_ADDRESS, publisher: operators.publisher, attester: operators.attester,
    policyHash, nextPolicy: NO_HASH, nextPublisher: ZERO_ADDRESS, nextAttester: ZERO_ADDRESS,
  };
  const mustHave = async (what: string, changes: Partial<typeof untouched>) => {
    mustEqual(`what the contract says after ${what}`, await readRights(lab, address), { ...untouched, ...changes });
  };
  const place: Place = { lab, address, wallet: walletOf(lab, issuer), transaction, mustHave };
  const [publisher, attester] = [newAddress(), newAddress()];
  await web.visit("W13", "/manage", async (page) => {
    await expect(page.getByText("Connect a wallet to see its distributors.")).toBeVisible();
    await connect(page);
    await rowsOf(page, "Your distributors").getByRole("link", { name: shortAddress(address) }).click();
    await expect(page.getByRole("heading", { level: 1, name: `Manage ${shortAddress(address)}` })).toBeVisible();
    await changeRules(page, place, policy);
    await changeProfile(page, place);
    await returnTokens(page, place);
    await changeOperators(page, place, publisher, attester);
    // The next owner isn't a test wallet. If this run gets killed, no other one will find the distributor.
    await lab.hide([address]);
    await offerOwnership(page, place, heir.address);
  }, { wallet: place.wallet });
  const offered = { nextOwner: heir.address, nextPublisher: publisher, nextAttester: attester };
  await mustHave("all of the changes", offered);

  // The new owner isn't one yet, so the list is empty, and the address leads to the offer.
  const heirs = walletOf(lab, heir);
  await web.visit("W13", "/manage", async (page) => {
    await connect(page);
    await expect(page.getByText("This wallet doesn't own a distributor.")).toBeVisible();
    await page.getByLabel("Distributor address").fill(getAddress(address));
    await page.getByRole("button", { name: "Open distributor" }).click();
    transaction((await sendBy(page, page.getByRole("button", { name: "Accept ownership" }), heirs, "Ownership accepted")).transactionHash);
    await expect(sectionOf(page, "Rules").getByRole("button", { name: "Schedule new rules" })).toBeVisible();
  }, { wallet: heirs });
  await mustHave("the new owner has accepted", { ...offered, owner: heir.address, nextOwner: ZERO_ADDRESS });
  await finishOperators(web, place);
  await mustHave("the new operators took effect", { owner: heir.address, publisher, attester });
  return address;
}

type Rights = Awaited<ReturnType<typeof readRights>>;
type Place = {
  lab: Lab;
  address: Address;
  /** Of the issuer. */
  wallet: BrowserWallet;
  transaction: Notes["transaction"];
  /** Compares every right on the distributor, also those that nobody has touched. */
  mustHave: (what: string, changes: Partial<Rights>) => Promise<void>;
};

/** Schedules another recipient and takes that back. In between, everybody can see it. */
async function changeRules(page: Page, { lab, address, wallet, transaction, mustHave }: Place, policy: FixedPolicy): Promise<void> {
  const section = sectionOf(page, "Rules");
  await section.getByRole("button", { name: "Schedule new rules" }).click();
  const submit = section.locator("form").getByRole("button", { name: "Schedule new rules" });
  await expect(submit).toHaveAttribute("aria-disabled", "true");
  await expect(section.getByText("These rules apply already.")).toBeVisible();

  const shares = [...policy.shares.map(({ account, share }) => ({ account, share: BigInt(share) })), { account: newAddress(), share: 5n }];
  const next = { ...policy, shares: fixedRules(lab, shares).shares };
  const lines = shares.map(({ account, share }) => `${account}, ${share}\n`).join("");
  await chooseFile(page, "CSV file", "recipients.csv", new TextEncoder().encode(lines));
  const changes = async () => (await readRows(page, "Rules now and after the change")).map(([before, after]) => `${before ?? ""} > ${after ?? ""}`)[1];
  await untilShown(page, "what the new rules would change", changes, "2 addresses > 3 addresses");
  await lab.api.bookWrite();
  transaction((await sendBy(page, submit, wallet, "New rules scheduled")).transactionHash);
  const nextPolicy = hashPolicy(next);
  await mustHave("scheduling new rules", { nextPolicy });
  const waiting = await lab.api.until(`/v1/distributors/${address}`, distributorResponse, "new rules are waiting", (answer) => answer.pendingPolicy);
  mustEqual("the rules that everybody can read", waiting.policy, next);

  await page.getByRole("link", { name: "Open the public page" }).click();
  await expect(page).toHaveURL(`/d/${address}`);
  await expect(page.getByText(/^New rules take effect .+ UTC\./)).toBeVisible();
  await page.goBack();
  await expect(section.getByRole("heading", { name: "New rules are scheduled" })).toBeVisible();
  transaction((await sendBy(page, section.getByRole("button", { name: "Take the new rules back" }), wallet, "New rules taken back")).transactionHash);
  await expect(section.getByRole("heading", { name: "New rules are scheduled" })).toHaveCount(0);
  await mustHave("taking them back", {});
}

/** Costs a signature and no gas. */
async function changeProfile(page: Page, { lab, address, wallet }: Place): Promise<void> {
  const section = sectionOf(page, "Profile");
  const profile = { name: `Named on Manage ${address.slice(-6)}`, description: "Made by the acceptance suite of Azara, and worth nothing.", website: "https://example.org/program" };
  const { count } = wallet;
  await section.getByRole("button", { name: "Edit profile" }).click();
  const save = section.getByRole("button", { name: "Save profile" });
  await save.click();
  await mustExplain(page, section.getByLabel("Name"), "Enter a name.");
  await section.getByLabel("Name").fill(profile.name);
  await section.getByLabel("Description").fill(profile.description);
  await section.getByLabel("Website").fill("http://example.org/program");
  await save.click();
  await mustExplain(page, section.getByLabel("Website"), "Use an address that starts with https://.");
  await section.getByLabel("Website").fill("example.org/program");
  wallet.isDeclining = true;
  await save.click();
  await expect(section.getByText(DECLINED)).toBeVisible();
  wallet.isDeclining = false;
  await lab.api.bookWrite();
  await save.click();
  await expect(page.getByText("Profile saved")).toBeVisible();
  const { name, description, website } = await lab.api.until(`/v1/distributors/${address}`, distributorResponse, "the profile is saved", (answer) => answer.profile);
  mustEqual("the saved profile", { name, description, website }, profile);
  await expect(page.getByRole("heading", { level: 1, name: `Manage ${profile.name}` })).toBeVisible();
  mustEqual("the transactions for a profile", wallet.count - count, 0);
}

/** Somebody has sent a token that this distributor never pays out. */
async function returnTokens(page: Page, { lab, address, wallet, transaction }: Place): Promise<void> {
  const { token, symbol } = await lab.holding();
  await lab.minter.send({ to: token, data: encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [address, 5n * TOKEN] }) });
  const section = sectionOf(page, "Other tokens");
  const give = section.getByRole("button", { name: "Return other tokens" });
  const [which, amount, receiver] = [section.getByLabel("Token", { exact: true }), section.getByLabel("Amount"), newAddress()];
  await which.fill(ZERO_ADDRESS);
  await give.click();
  await mustExplain(page, which, "The payout asset can't be withdrawn.");
  await which.fill(getAddress(token));
  await expect(section.getByText(`The distributor holds 5 ${symbol}.`)).toBeVisible();
  await amount.fill("5.000000000000000001");
  await give.click();
  await mustExplain(page, amount, "The distributor holds less than that.");
  const returned = (5n * TOKEN) / 2n;
  await amount.fill(formatAmount(returned, 18));
  await section.getByLabel("Send it to").fill(getAddress(receiver));
  const receipt = await sendBy(page, give, wallet, `Returned 2.5 ${symbol}`);
  transaction(receipt.transactionHash);
  mustEqual("what came back", await gained(lab, receiver, receipt, token), returned);
}

/** Schedules other operators, takes that back, and schedules them again. */
async function changeOperators(page: Page, { wallet, transaction, mustHave }: Place, publisher: Address, attester: Address): Promise<void> {
  const section = sectionOf(page, "Advanced");
  await section.locator("summary").click();
  const form = section.locator("form");
  const schedule = async (first: Address, second: Address) => {
    await form.getByLabel("New publisher").fill(getAddress(first));
    await form.getByLabel("New attester").fill(getAddress(second));
  };
  const submit = form.getByRole("button", { name: "Schedule new operators" });
  await schedule(publisher, publisher);
  await submit.click();
  await mustExplain(page, form.getByLabel("New attester"), "The publisher and the attester must be two different addresses.");
  const change = { nextPublisher: publisher, nextAttester: attester };
  await schedule(publisher, attester);
  transaction((await sendBy(page, submit, wallet, "New operators scheduled")).transactionHash);
  await mustHave("scheduling new operators", change);
  await expect(section.getByRole("heading", { name: "New operators are scheduled" })).toBeVisible();
  transaction((await sendBy(page, section.getByRole("button", { name: "Take the new operators back" }), wallet, "New operators taken back")).transactionHash);
  await mustHave("taking them back", {});
  // The form has closed after the first change.
  await section.locator("summary").click();
  await schedule(publisher, attester);
  transaction((await sendBy(page, submit, wallet, "New operators scheduled")).transactionHash);
  await mustHave("scheduling them again", change);
}

/** Offers the distributor to somebody, takes the offer back, and makes it again. */
async function offerOwnership(page: Page, { wallet, transaction }: Place, heir: Address): Promise<void> {
  const section = sectionOf(page, "Ownership");
  const [field, offer] = [section.getByLabel("New owner"), section.getByRole("button", { name: "Transfer ownership" })];
  const words = `Ownership offered to ${shortAddress(heir)}`;
  await field.fill(getAddress(wallet.address));
  await offer.click();
  await mustExplain(page, field, "This address already owns the distributor.");
  await field.fill(getAddress(heir));
  transaction((await sendBy(page, offer, wallet, words)).transactionHash);
  transaction((await sendBy(page, section.getByRole("button", { name: "Take the offer back" }), wallet, "Offer taken back")).transactionHash);
  await field.fill(getAddress(heir));
  transaction((await sendBy(page, offer, wallet, words)).transactionHash);
}

/** The former issuer has no buttons left but one: once the delay is over, anybody can finish a change of operators. */
async function finishOperators(web: Web, { lab, address, wallet, transaction }: Place): Promise<void> {
  const { client, watch } = lab;
  const [, , effectiveAt] = await client.readContract({ abi: distributorAbi, address, functionName: "pendingRoles" });
  await watch.untilTime(effectiveAt);
  await web.visit("W13", `/manage/${address}`, async (page) => {
    await connect(page);
    await expect(page.getByText("This wallet doesn't own this distributor.")).toBeVisible();
    const buttons = await page.getByRole("main").getByRole("button").allInnerTexts();
    must(!buttons.some((name) => /^(Stop|Schedule|Edit|Return|Transfer|Take)/.test(name)), `a stranger is offered ${buttons.join(", ")}`);
    const receipt = await sendBy(page, page.getByRole("button", { name: "Put the new operators into effect" }), wallet, "New operators in effect");
    transaction(receipt.transactionHash);
  }, { wallet });
}
