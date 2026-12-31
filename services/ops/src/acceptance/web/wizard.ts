// W4 to W6: distributors made in the wizard, by people who paste, upload and mistype. The contract has
// to be exactly what was entered, and nothing may be sent while something is wrong.
import type { Locator, Page } from "@playwright/test";
import { maxPoolOf } from "@azara/chain/config";
import { formatAmount, hashPolicy, lowestMinAmount, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import { configResponse } from "@azara/protocol/api";
import { encodeFunctionData, erc20Abi, getAddress, parseEventLogs } from "viem";
import { lowercase } from "../../context.ts";
import { mustEqual, present } from "../check.ts";
import { fixedRules, gained, holderRules, HOUR, mintAbi, MIN_POOL, NOBODY, POOL, readPayouts, splitPool, untilOpen } from "../distributors.ts";
import type { Notes } from "../runner.ts";
import { readNow } from "../wallets.ts";
import {
  CONFIRMED_WITHIN_MS, connect, dateText, ETH, exactText, expect, inUnits, lengthText, mustExplain, readAmounts, readRows, rowsOf, sectionOf, sendBy, sentence,
  untilShown,
} from "./pages.ts";
import { labOf, newAddress, walletOf } from "./shared.ts";
import type { Lab, Web } from "./shared.ts";
import { untilAlive } from "./visits.ts";
import type { BrowserWallet } from "./wallet.ts";

const STEPS = ["Payout asset", "Recipients", "Schedule", "Fixed share", "Review"];
export const QUESTIONS = { asset: "Which asset will recipients get?", recipients: "Who gets paid?", splitter: "Route revenue through a splitter?" };
export const PROMISES = [
  "I understand that the payout asset can't be withdrawn once it's in the distributor.",
  "I'm responsible for making sure this payout program is lawful where I operate.",
];
/** The page asks for the new distributor, and says so, until the API has read it from the chain. */
export const NOT_READ_YET = /^404 \/v1\/distributors\/0x[0-9a-f]{40}$/;
const MULTISIG = "Consider a multisig. Whoever holds this key can stop epochs and schedule changes.";
/** The first look at a token goes through all of its transfers. */
const CHECKED_WITHIN_MS = 60_000;
const DAY = 24n * HOUR;
const MINUTE = 60n;

type Unit = { symbol: string; decimals: number };
type Schedule = { startAt: bigint; reviewPeriod: bigint; claimWindow: bigint };

/** The heading gets the focus when a step opens, so that a screen reader says where somebody is. Its number is hidden from view. */
export const stepHeading = (page: Page, step: number): Locator =>
  page.getByRole("heading", { level: 2, name: new RegExp(`^${STEPS[step] ?? ""} ?, step ${step + 1} of ${STEPS.length}$`) });

/** The description belongs to the name of an answer, and one of them is part of another: `ETH` and `WETH`. */
export const answerTo = (page: Page, question: string, answer: string) =>
  page.getByRole("group", { name: question }).getByRole("radio", { name: new RegExp(`^${answer} `) });
export const fieldOf = (page: Page, label: string) => page.getByRole("main").getByLabel(label, { exact: true });

/** The field for the start knows no seconds. */
const minutesFromNow = async ({ client }: Lab, minutes: bigint): Promise<bigint> => ((await client.getBlock()).timestamp / MINUTE + minutes) * MINUTE;

const fieldText = (at: bigint) => new Date(1_000 * Number(at)).toISOString().slice(0, 16);

export async function goOn(page: Page, step: number): Promise<void> {
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(stepHeading(page, step)).toBeFocused();
}

async function fillSchedule(page: Page, { period }: Lab, { startAt, reviewPeriod, claimWindow }: Schedule): Promise<void> {
  await fieldOf(page, "Period").selectOption(String(period));
  await fieldOf(page, "Start").fill(fieldText(startAt));
  for (const [label, seconds] of [["Review period", reviewPeriod], ["Claim window", claimWindow]] as const) {
    const { count, unit } = inUnits(seconds);
    await fieldOf(page, label).fill(count);
    await fieldOf(page, `${label}, unit`).selectOption({ label: unit });
  }
  const [closes, opens] = [startAt + period, startAt + period + reviewPeriod];
  await expect(page.getByText(`First epoch closes ${dateText(closes)}, then opens for claims around ${dateText(opens)}.`)).toBeVisible();
}

type Created = { address: Address; splitter: Address | null };

/** Presses the last button. The rules go to the API first. */
export async function create(page: Page, lab: Lab, wallet: BrowserWallet, notes: Notes): Promise<Created> {
  await lab.api.bookWrite();
  await page.getByRole("button", { name: "Create distributor" }).click();
  return await untilCreated(page, lab, wallet, notes);
}

/** Reads from the chain what has become of it. */
export async function untilCreated(page: Page, lab: Lab, wallet: BrowserWallet, { evidence, transaction }: Notes): Promise<Created> {
  await expect(page.getByRole("heading", { level: 1, name: "Your distributor is ready" })).toBeVisible({ timeout: CONFIRMED_WITHIN_MS });
  const { logs, transactionHash } = await wallet.receipt();
  transaction(transactionHash);
  const [made] = parseEventLogs({ abi: factoryAbi, eventName: "DistributorCreated", logs });
  const [split] = parseEventLogs({ abi: factoryAbi, eventName: "SplitterCreated", logs });
  const address = lowercase(present(made, "the page says that a distributor is ready, and the chain has none").args.distributor);
  lab.created.add(address);
  evidence({ distributor: address });
  return { address, splitter: split === undefined ? null : lowercase(split.args.splitter) };
}

/** What can never change, and what only the issuer can. */
export function readTerms({ client, link }: Lab, address: Address) {
  return readNow(link, async (blockNumber) => {
    const read = { abi: distributorAbi, address, blockNumber } as const;
    const [owner, asset, reviewPeriod, claimWindow, startAt, policyHash] = await Promise.all([
      client.readContract({ ...read, functionName: "owner" }), client.readContract({ ...read, functionName: "asset" }),
      client.readContract({ ...read, functionName: "reviewPeriod" }), client.readContract({ ...read, functionName: "claimWindow" }),
      client.readContract({ ...read, functionName: "nextPeriodStart" }), client.readContract({ ...read, functionName: "policyHash" }),
    ]);
    return { owner: lowercase(owner), asset: lowercase(asset), reviewPeriod, claimWindow, startAt, policyHash };
  });
}

/** The field for funds stands on the page right after the creation. */
async function sendFirstFunds(page: Page, lab: Lab, wallet: BrowserWallet, target: Address, amount: bigint, asset: Unit & { address?: Address }): Promise<void> {
  await expect(page.getByRole("button", { name: `Copy funding address ${getAddress(target)}`, exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "Funding address as a QR code" })).toBeVisible();
  await fieldOf(page, "Amount").fill(formatAmount(amount, asset.decimals));
  const receipt = await sendBy(page, page.getByRole("button", { name: "Send first funds" }), wallet, new RegExp(`^Sent [\\d.,]+ ${asset.symbol}`));
  mustEqual("what has arrived", await gained(lab, target, receipt, asset.address), amount);
}

/** W4 */
export async function createWithList(web: Web, notes: Notes): Promise<void> {
  const lab = labOf(web);
  const wallet = walletOf(lab, lab.nextIssuer());
  const policy = fixedRules(lab, [60n, 30n, 10n].map((share) => ({ account: newAddress(), share })));
  // Spreadsheets write lists in their own ways.
  const file = `\uFEFFAddress;Share\r\n${policy.shares.map(({ account, share }) => `"${getAddress(account)}";${share}\r\n`).join("")}`;
  const name = `Made in the wizard ${newAddress().slice(2, 8)}`;

  const address = await web.visit("W4", "/create", async (page) => {
    await answerTo(page, QUESTIONS.asset, "ETH").check();
    await goOn(page, 1);
    await answerTo(page, QUESTIONS.recipients, "Fixed list").check();
    await page.getByLabel("CSV file").setInputFiles({ name: "recipients.csv", mimeType: "text/csv", buffer: Buffer.from(file) });
    const largestFirst = [...policy.shares].sort((a, b) => Number(b.share) - Number(a.share)).map(({ account, share }) => [account, share, `${share}%`]);
    await untilShown(page, "the parts of the recipients", () => readRows(page, "Recipients and their parts"), largestFirst);
    await goOn(page, 2);
    await fieldOf(page, "Minimum pool").fill(formatAmount(MIN_POOL, ETH.decimals));
    const schedule = { startAt: await minutesFromNow(lab, 2n), reviewPeriod: lab.limits.minReviewPeriod, claimWindow: DAY };
    await fillSchedule(page, lab, schedule);
    await goOn(page, 3);
    // Whatever was entered is still there after a reload.
    await page.reload();
    await untilAlive(page, web.signal);
    await expect(stepHeading(page, 3)).toBeVisible();
    await goOn(page, 4);
    await expect(sentence(page, /^Every .+, 3 addresses split the pool by fixed shares\.$/)).toBeVisible();
    await connect(page);
    await expect(fieldOf(page, "Owner")).toHaveValue(getAddress(wallet.address));
    await expect(page.getByText(MULTISIG)).toBeVisible();
    for (const promise of PROMISES) await page.getByRole("checkbox", { name: promise }).check();
    const { address: made, splitter } = await create(page, lab, wallet, notes);
    mustEqual("what the contract stores", { ...(await readTerms(lab, made)), splitter }, {
      ...schedule, owner: wallet.address, asset: ZERO_ADDRESS, policyHash: hashPolicy(policy), splitter: null,
    });

    await sendFirstFunds(page, lab, wallet, made, POOL, ETH);
    await fieldOf(page, "Name").fill(name);
    await fieldOf(page, "Description").fill("Made by the acceptance suite of Azara, and worth nothing.");
    await lab.api.bookWrite();
    await page.getByRole("button", { name: "Save profile" }).click();
    await expect(page.getByText("Profile saved")).toBeVisible();
    await page.getByRole("link", { name: "Open the public page" }).click();
    await expect(page).toHaveURL(`/d/${made}`);
    await untilShown(page, "the name on the public page", () => page.getByRole("heading", { level: 1 }).innerText(), name);

    // The way back still leads to the new distributor, until somebody starts another one.
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: "Your distributor is ready" })).toBeVisible();
    await page.getByRole("button", { name: "Create another distributor" }).click();
    await expect(answerTo(page, QUESTIONS.asset, "ETH")).not.toBeChecked();
    return made;
  }, { wallet, expected: NOT_READ_YET });
  mustEqual("what the wallet was asked for", wallet.asked, ["eth_requestAccounts", "eth_sendTransaction", "eth_sendTransaction", "eth_signTypedData_v4"]);

  // The rules are of use only if Azara can compute with them.
  await untilOpen(lab, address);
  const payouts = await readPayouts(lab, address, 1n);
  mustEqual("the first payouts", new Map(payouts.map(({ account, amount }) => [account, BigInt(amount)])), splitPool(POOL, policy));
}

/** W5 */
export async function createForHolders(web: Web, notes: Notes): Promise<void> {
  const lab = labOf(web);
  const { config, dollar, minter } = lab;
  const { token, symbol, excluded } = await lab.holding();
  const wallet = walletOf(lab, lab.nextIssuer());
  const [treasury, beneficiary] = [newAddress(), newAddress()];
  // Nobody touches the two minimums, so the page has to suggest them.
  const most = maxPoolOf(config, dollar.address);
  const policy = holderRules(lab, token, [excluded, NOBODY, treasury], { asset: dollar.address, minPool: most / 200n });
  const [revenue, shareBps] = [100_000_000n, 1_250n];
  await minter.send({ to: dollar.address, data: encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [wallet.address, revenue] }) });

  await web.visit("W5", "/create", async (page) => {
    await connect(page);
    await answerTo(page, QUESTIONS.asset, dollar.symbol).check();
    await goOn(page, 1);
    await answerTo(page, QUESTIONS.recipients, "Token holders").check();
    await fieldOf(page, "Token address").fill(getAddress(token));
    await expect(sentence(page, /^Staging Token \(StagingToken\), \d+ transfers in the last 24 hours$/)).toBeVisible({ timeout: CHECKED_WITHIN_MS });
    const contracts = page.getByRole("group", { name: `These contracts hold ${symbol}. Exclude the ones that shouldn't get paid, such as liquidity pools.` });
    const boxOf = (account: Address) => contracts.getByRole("listitem").filter({ has: page.locator(`[title="${getAddress(account)}"]`) }).getByRole("checkbox");
    await expect(boxOf(NOBODY)).toBeChecked();
    // Azara can't know what a contract is for, so it leaves the choice to the issuer.
    await expect(boxOf(excluded)).not.toBeChecked();
    await boxOf(excluded).check();
    await fieldOf(page, "More addresses to exclude").fill(getAddress(treasury));
    await goOn(page, 2);
    const schedule = { startAt: await minutesFromNow(lab, 10n), reviewPeriod: lab.limits.minReviewPeriod, claimWindow: DAY };
    await fillSchedule(page, lab, schedule);
    await goOn(page, 3);
    await answerTo(page, QUESTIONS.splitter, "Yes, share a fixed percentage").check();
    await fieldOf(page, "Share for recipients").fill("12.5");
    await fieldOf(page, "Beneficiary of the rest").fill(getAddress(beneficiary));
    await expect(page.getByText(`This percentage can never change. Only ${dollar.symbol} is shared. Other tokens belong to the beneficiary.`)).toBeVisible();
    await goOn(page, 4);
    const least = exactText(lowestMinAmount(most), dollar);
    await expect(sentence(page, new RegExp(
      `^Every .+, holders of ${symbol} share the pool in proportion to their average balance\\. 3 addresses are excluded\\. Payouts under ${least.replaceAll(".", "\\.")} are skipped\\.$`,
    ))).toBeVisible();
    for (const promise of PROMISES) await page.getByRole("checkbox", { name: promise }).check();
    const { address, splitter } = await create(page, lab, wallet, notes);
    mustEqual("what the contract stores", await readTerms(lab, address), {
      ...schedule, owner: wallet.address, asset: dollar.address, policyHash: hashPolicy(policy),
    });
    const target = present(splitter, "there is no splitter");
    mustEqual("what the splitter stores", await readSplitter(lab, target), { distributor: address, beneficiary, shareBps });

    await expect(page.getByRole("heading", { name: "Send revenue to the splitter" })).toBeVisible();
    await sendFirstFunds(page, lab, wallet, target, revenue, dollar);
    await page.getByRole("link", { name: "Open the public page" }).click();
    await expect(page).toHaveURL(`/d/${address}`);
    const shared = (revenue * shareBps) / 10_000n;
    const rest = revenue - shared;
    const row = rowsOf(page, "Splitters");
    await release(page, row.getByRole("button", { name: /^Release/ }));
    await untilShown(page, "what the splitter has passed on", () => readSums(lab, target, address, dollar.address), { received: revenue, shared, owed: rest, arrived: shared });
    const mustShow = (waiting: bigint) =>
      untilShown(page, "the sums of the splitter", () => readAmounts(row), [revenue, shared, waiting].map((amount) => exactText(amount, dollar)));
    await mustShow(rest);
    await untilShown(page, "what the distributor has received", async () => (await readAmounts(sectionOf(page, "Funds")))[0], exactText(shared, dollar));

    // Azara leaves this to others, so nobody can be faster.
    const sent = await sendBy(page, row.getByRole("button", { name: /^Send the rest/ }), wallet, "Sent the rest");
    mustEqual("what the beneficiary got", await gained(lab, beneficiary, sent, dollar.address), rest);
    await mustShow(0n);
  }, { wallet, expected: NOT_READ_YET });
}

/** Azara's publisher releases what is worth the gas, too, and may do it in the same second. Then the page says that nothing is left. */
export async function release(page: Page, button: Locator): Promise<void> {
  await button.click();
  const answer = page.getByText("Released the funds").or(page.getByText("There is nothing to release right now."));
  // When the publisher comes between the check and the transaction, this stands below the table and in a message.
  await expect(answer.first()).toBeVisible({ timeout: CONFIRMED_WITHIN_MS });
}

/** What a splitter has done with its asset by its own account, and how much of it the distributor holds. */
export function readSums({ client, link }: Pick<Lab, "client" | "link">, splitter: Address, distributor: Address, asset: Address) {
  return readNow(link, async (blockNumber) => {
    const read = { abi: splitterAbi, address: splitter, blockNumber } as const;
    const [received, shared, owed, arrived] = await Promise.all([
      client.readContract({ ...read, functionName: "totalReceived" }), client.readContract({ ...read, functionName: "totalShared" }),
      client.readContract({ ...read, functionName: "owed" }),
      client.readContract({ abi: erc20Abi, address: asset, functionName: "balanceOf", args: [distributor], blockNumber }),
    ]);
    return { received, shared, owed, arrived };
  });
}

function readSplitter({ client, link }: Lab, address: Address) {
  return readNow(link, async (blockNumber) => {
    const read = { abi: splitterAbi, address, blockNumber } as const;
    const [distributor, beneficiary, shareBps] = await Promise.all([
      client.readContract({ ...read, functionName: "distributor" }), client.readContract({ ...read, functionName: "beneficiary" }),
      client.readContract({ ...read, functionName: "shareBps" }),
    ]);
    return { distributor: lowercase(distributor), beneficiary: lowercase(beneficiary), shareBps: BigInt(shareBps) };
  });
}

/** Tries to go on with a mistake in a field. The page has to say what it is, and to stay where it is. */
async function mustStay(page: Page, step: number, field: Locator, problem: string): Promise<void> {
  await page.getByRole("button", { name: step === STEPS.length - 1 ? "Create distributor" : "Continue" }).click();
  await mustExplain(page, field, problem);
  await expect(stepHeading(page, step)).toBeVisible();
}

const NOT_AN_ADDRESS = "An address is 0x and 40 characters, digits or letters from a to f.";
const TYPO = "This address has a typo. Copy it again.";
const ZERO = "This is the zero address. Nobody can use what is sent there.";
const ZERO_OWNER = "This is the zero address. Nobody can use it.";
const LINE_TYPO = "this address has a typo. Copy it again";

/** An address with one letter in the wrong case, which is how a typo shows. */
function mistype(address: Address): string {
  const right = getAddress(address);
  const at = right.search(/(?<=^0x.*)[a-fA-F]/);
  const letter = right.charAt(at);
  return right.slice(0, at) + (letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase()) + right.slice(at + 1);
}

/** W6 */
export async function refuseMistakes(web: Web, { evidence }: Notes): Promise<void> {
  const lab = labOf(web);
  const { api, config, period } = lab;
  const { limits } = await api.get("/v1/config", configResponse);
  const { token } = await lab.holding();
  const wallet = walletOf(lab, lab.nextIssuer());
  const most = maxPoolOf(config, ZERO_ADDRESS);
  const [first, second] = [getAddress(newAddress()), getAddress(newAddress())];
  let refused = 0;
  const written: string[] = [];

  await web.visit("W6", "/create", async (page) => {
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().startsWith(`${api.url}/`)) written.push(request.url());
    });
    /** Puts each of these into a field, one after the other. */
    const refuseAll = async (step: number, field: Locator, mistakes: readonly (readonly [text: string, problem: string])[]) => {
      for (const [text, problem] of mistakes) {
        await field.fill(text);
        await mustStay(page, step, field, problem);
        refused += 1;
      }
    };
    const choose = async (step: number, question: string, answer: string, problem: string) => {
      await mustStay(page, step, page.getByRole("group", { name: question }).getByRole("radio").first(), problem);
      await answerTo(page, question, answer).check();
      refused += 1;
    };

    await choose(0, QUESTIONS.asset, "ETH", "Choose the asset that recipients will get.");
    await goOn(page, 1);
    await choose(1, QUESTIONS.recipients, "Fixed list", "Choose who gets paid.");
    const list = fieldOf(page, "Recipients and shares");
    await refuseAll(1, list, [
      ["", "Enter at least one recipient."],
      [`${first}, 1\n${first.toLowerCase()}, 2`, "Line 2: this address is already on line 1."],
      [first, "Line 1: the share is missing."],
      [`${first}, 0`, "Line 1: the share must be a whole number above zero."],
      [`${first}, 1.5`, "Line 1: the share must be a whole number above zero."],
      [`${first}, 1,500`, "Line 1: write one address and one share, without a comma inside the share."],
      [`${first}, 1\n0x12, 1`, "Line 2: an address is 0x and 40 characters, digits or letters from a to f."],
      [`${mistype(newAddress())}, 1`, `Line 1: ${LINE_TYPO}.`],
      [`${ZERO_ADDRESS}, 1`, "Line 1: this is the zero address. Nobody can use what is sent there."],
      [Array.from({ length: limits.maxShares + 1 }, () => `${newAddress()}, 1`).join("\n"), `The list has ${limits.maxShares + 1} recipients. It can have at most ${limits.maxShares}.`],
      [`${first}, 0\n${second}`, "2 lines need attention."],
    ]);
    // With more than one, each line is named below the field.
    for (const line of ["Line 1: the share must be a whole number above zero.", "Line 2: the share is missing."]) {
      await expect(page.getByRole("listitem").filter({ hasText: line })).toBeVisible();
    }

    await answerTo(page, QUESTIONS.recipients, "Token holders").check();
    const address = fieldOf(page, "Token address");
    await refuseAll(1, address, [["", "Enter the address of the token."], ["0x12", NOT_AN_ADDRESS], [mistype(token), TYPO]]);
    // Nothing is at this address. The page finds that out by itself.
    await address.fill(first);
    await expect(page.getByText("This address isn't an ERC-20 token.")).toBeVisible({ timeout: CHECKED_WITHIN_MS });
    await mustStay(page, 1, address, "This address isn't an ERC-20 token.");
    await address.fill(token);
    const others = fieldOf(page, "More addresses to exclude");
    await others.waitFor({ timeout: CHECKED_WITHIN_MS });
    await refuseAll(1, others, [[`${first}\n0x12`, "Line 2: an address is 0x and 40 characters, digits or letters from a to f."]]);
    await others.fill("");
    await goOn(page, 2);

    const largest = exactText(most, ETH);
    const [review, claim] = [fieldOf(page, "Review period"), fieldOf(page, "Claim window")];
    const reviewUnit = fieldOf(page, "Review period, unit");
    const pool = fieldOf(page, "Minimum pool");
    await fieldOf(page, "Period").selectOption(String(period));
    await refuseAll(2, pool, [
      ["", "Enter an amount."],
      [formatAmount(most + 1n, ETH.decimals), `One epoch pays out at most ${largest}, so a larger minimum would never be reached.`],
    ]);
    await pool.fill(formatAmount(most, ETH.decimals));
    const payout = fieldOf(page, "Minimum payout");
    const least = lowestMinAmount(most);
    await refuseAll(2, payout, [
      [formatAmount(least - 1n, ETH.decimals), `Token holders need a minimum payout of at least ${exactText(least, ETH)}.`],
      [formatAmount(most + 1n, ETH.decimals), `Nobody can get more than ${largest} from one epoch, so nobody would ever be paid.`],
    ]);
    await payout.fill(formatAmount(least, ETH.decimals));

    const [shortest, longest] = [lengthText(BigInt(limits.minReviewPeriod)), lengthText(BigInt(limits.maxReviewPeriod))];
    await reviewUnit.selectOption({ label: "days" });
    await refuseAll(2, review, [["", "Enter a whole number."], ["1.5", "Enter a whole number."], ["99999", `The review period can be ${shortest} to ${longest}.`]]);
    const whole = inUnits(period);
    await reviewUnit.selectOption({ label: whole.unit });
    await refuseAll(2, review, [[whole.count, `The review period has to be shorter than the period, which is ${lengthText(period)}.`]]);
    const shorter = inUnits(BigInt(limits.minReviewPeriod));
    await reviewUnit.selectOption({ label: shorter.unit });
    await review.fill(shorter.count);
    await fieldOf(page, "Claim window, unit").selectOption({ label: "days" });
    await refuseAll(2, claim, [
      ["0", "Enter a whole number."],
      ["99999", `The claim window can be ${lengthText(BigInt(limits.minClaimWindow))} to ${lengthText(BigInt(limits.maxClaimWindow))}.`],
    ]);
    await claim.fill("1");
    const start = fieldOf(page, "Start");
    await refuseAll(2, start, [["", "Enter a date and a time."], ["2020-01-01T00:00", `The start can be at most ${lengthText(BigInt(limits.startRange))} away from now, before or after.`]]);
    await start.fill(fieldText(await minutesFromNow(lab, 60n)));
    await goOn(page, 3);

    await answerTo(page, QUESTIONS.splitter, "Yes, share a fixed percentage").check();
    const share = fieldOf(page, "Share for recipients");
    const percentages = ["", "0", "100", "12.345", "half"].map((text) => [text, "Enter a percentage from 0.01 to 99.99."] as const);
    await refuseAll(3, share, percentages);
    await share.fill("99.99");
    const beneficiary = fieldOf(page, "Beneficiary of the rest");
    await refuseAll(3, beneficiary, [["", "Enter an address."], [ZERO_ADDRESS, ZERO], [mistype(newAddress()), TYPO]]);
    await beneficiary.fill(second);
    await goOn(page, 4);

    await connect(page);
    const owner = fieldOf(page, "Owner");
    await refuseAll(4, owner, [["", "Enter an address."], [ZERO_ADDRESS, ZERO_OWNER], ["0x12", NOT_AN_ADDRESS]]);
    // Nobody is told to consider a multisig who has one.
    await owner.fill(token);
    await expect(page.getByText(MULTISIG)).toHaveCount(0);
    await owner.fill(first);
    await expect(page.getByText(MULTISIG)).toBeVisible();
    for (const promise of PROMISES) {
      const box = page.getByRole("checkbox", { name: promise });
      await mustStay(page, 4, box, "Confirm this to go on.");
      await box.check();
      refused += 1;
    }
  }, { wallet });
  mustEqual("what has left the page", { written, asked: wallet.asked }, { written: [], asked: ["eth_requestAccounts"] });
  evidence({ refusedEntries: refused });
}
