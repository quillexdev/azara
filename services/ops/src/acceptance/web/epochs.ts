// W7: what the pages say about an epoch in every state that it can be in. Most of these distributors
// have operators of their own, because Azara's would move on before anybody has looked.
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { firstBlockAtOrAfter } from "@azara/chain/blocks";
import { computeEpoch, formatAmount, proofFor, writeLedger } from "@azara/protocol";
import type { Address, EpochResult, FixedPolicy, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { encodeFunctionData, getAddress, parseEventLogs } from "viem";
import { mustEqual, present } from "../check.ts";
import {
  createDistributor, fixedRules, HOUR, payIn, POOL, prepareClaim, publishRules, splitPool, startPaying, untilOpen,
} from "../distributors.ts";
import { NOWHERE } from "../runner.ts";
import type { Notes } from "../runner.ts";
import { patiently, readNow } from "../wallets.ts";
import type { Wallet } from "../wallets.ts";
import { chooseFile, ETH, exactText, expect, readAmounts, readRows, rowsOf, sectionOf, sentence, untilShown } from "./pages.ts";
import { recompute } from "./recompute.ts";
import { labOf, nameDistributor, newAddress } from "./shared.ts";
import type { Lab, Web } from "./shared.ts";

/** Three quarters of it are a whole number, so the page shows a whole percent. */
const SHARED = 1_000_000_000_000n;
const EPOCHS = 3n;
/** Longer than any run, so that nobody finds one of these epochs open. */
const LONG_REVIEW = 24n * HOUR;
/** Nobody serves a file there. The page only has to say that the publisher names it. */
const LEDGER_AT = "https://example.org/azara/epoch.ledger";
/** So many payouts stand on one page. */
const ROWS = 25;

type Rules = { policy: FixedPolicy; hash: Hex };
type Operated = Rules & { address: Address; publisher: Wallet; attester: Wallet; startAt: bigint };
type Computed = EpochResult & { ledger: Uint8Array };

/** Distributors that stay as they are for as long as the suite runs. */
export type Examples = {
  /** Epoch 1 is closed after one claim, epoch 2 has ended without any, and epoch 3 was cancelled. */
  ends: { address: Address; ledger: Uint8Array; claimed: bigint };
  /** Epoch 1 waits for the end of a long review. */
  review: Operated & { recipient: Address };
  /** One of two recipients was too late. */
  missed: { address: Address; late: Address; amount: bigint };
  /** Everything that an issuer can schedule is scheduled, and an epoch is in review. */
  busy: { address: Address; issuer: Wallet };
};

const OPENED = ["Period closed", "Proposed", "Attested", "Claims open", "Claims end"];
const LOOKS = {
  proposed: { status: "Proposed", says: /^The publisher has proposed this epoch\. The attester hasn't confirmed it yet\.$/, timeline: OPENED },
  stale: { status: "Expired proposal", says: /^The attester didn't confirm it within .+, so anyone can cancel it\.$/, timeline: ["Period closed", "Proposed", "Proposal expired"] },
  review: { status: "In review", says: /^The attester (reached the same result|has confirmed it)\. The issuer can still stop the epoch\. Claims open in .+\.$/, timeline: OPENED },
  open: { status: "Open", says: /^Recipients can claim until .+ UTC\. Nobody can stop the epoch anymore\.$/, timeline: OPENED },
  ended: { status: "Ended", says: /^The claim window is over, so claims no longer work\.$/, timeline: OPENED },
  closed: { status: "Closed", says: /^The claim window is over\. What nobody claimed has been released for a later epoch\.$/, timeline: [...OPENED, "Closed"] },
  cancelled: { status: "Cancelled", says: /^The epoch was stopped before claims opened, and its funds went back to the pool\.$/, timeline: ["Period closed", "Proposed", "Cancelled"] },
};

type Expected = {
  id: number;
  look: keyof typeof LOOKS;
  /** What the table says about claims. Null while other flows still claim. */
  claimed: string | null;
  /** Where it differs from the usual one. */
  timeline?: string[];
};

/** Goes from a distributor to one of its epochs. Both pages learn of a change by themselves. */
export async function mustShowEpoch(page: Page, { id, look, claimed, timeline }: Expected): Promise<void> {
  const { status, says, timeline: usual } = LOOKS[look];
  await untilShown(page, `what the page of the distributor says about epoch ${id}`, async () => {
    const row = (await readRows(page, "Epochs")).find(([name]) => name === `Epoch ${id}`);
    return [row?.[1], claimed === null ? null : row?.[5]];
  }, [status, claimed]);
  await rowsOf(page, "Epochs").getByRole("link", { name: `Epoch ${id}`, exact: true }).click();
  const title = page.getByRole("heading", { level: 1, name: `Epoch ${id}`, exact: true });
  await expect(title).toBeVisible();
  await untilShown(page, `what the page of epoch ${id} says`, async () => (await title.locator("..").innerText()).split(/\s*\n\s*/), [`Epoch ${id}`, status]);
  await expect(page.getByRole("main").getByText(says)).toBeVisible();
  const steps = page.getByRole("list", { name: "What happened to this epoch" }).locator("li > p:first-of-type");
  mustEqual(`the timeline of epoch ${id}`, await steps.allInnerTexts(), timeline ?? usual);
}

/** W7 */
export async function showEveryStatus(web: Web, { evidence }: Notes): Promise<void> {
  const lab = labOf(web);
  const rules = await publishTwoShares(lab);
  const [{ ends, review, missed }, proposal] = await Promise.all([web.examples(), showProposal(web, lab, rules), listPayouts(web, lab)]);
  await Promise.all([showEnds(web, lab, ends), showReview(web, review), showMissed(web, lab, missed)]);
  evidence({ closedEndedCancelled: ends.address, inReview: review.address, expiredPayout: missed.address, proposedStale: proposal });
}

/** For three quarters and one quarter. */
async function publishTwoShares(lab: Lab): Promise<Rules> {
  const policy = fixedRules(lab, [{ account: newAddress(), share: 3n }, { account: newAddress(), share: 1n }]);
  return { policy, hash: await publishRules(lab, policy) };
}

export async function prepareExamples(lab: Lab): Promise<Examples> {
  const rules = await publishTwoShares(lab);
  const [ends, review, missed, busy] = await Promise.all([endEpochs(lab, rules), startReview(lab, rules), missWindow(lab), scheduleEverything(lab, rules)]);
  return { ends, review, missed, busy };
}

/** A distributor that somebody else serves. It has funds for three epochs, and as many periods are over. */
async function createOperated(lab: Lab, rules: Rules, terms: { reviewPeriod?: bigint; claimWindow?: bigint }): Promise<Operated> {
  const { client, limits: { roleDelay }, period, stranger, watch } = lab;
  // They take turns, so these are three different ones.
  const [issuer, publisher, attester] = [lab.nextIssuer(), lab.nextIssuer(), lab.nextIssuer()];
  const { timestamp } = await client.getBlock();
  const startAt = timestamp + roleDelay - EPOCHS * lab.period;
  const { address } = await createDistributor(lab, NOWHERE, { issuer, policyHash: rules.hash, startAt, ...terms });
  const { logs } = await issuer.send({
    to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "scheduleRoles", args: [publisher.address, attester.address] }),
  });
  const [scheduled] = parseEventLogs({ abi: distributorAbi, eventName: "RolesScheduled", logs });
  await watch.untilTime(present(scheduled, "nothing was scheduled").args.effectiveAt);
  await stranger.send({ to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "applyRoles" }) });
  // Azara would have used funds that came earlier.
  await payIn(NOWHERE, issuer, address, EPOCHS * SHARED);
  await watch.untilTime(startAt + EPOCHS * period);
  return { ...rules, address, publisher, attester, startAt };
}

/** Computes an epoch and proposes it, as a publisher does. */
async function propose(lab: Lab, { address, publisher, startAt, policy, hash }: Operated, id: bigint): Promise<Computed> {
  const { client, config, period, signal } = lab;
  const [periodStart, periodEnd] = [startAt + (id - 1n) * period, startAt + id * period];
  const [startBlock, endBlock] = await patiently(signal, () =>
    Promise.all([firstBlockAtOrAfter(client, periodStart), firstBlockAtOrAfter(client, periodEnd)]));
  const epoch = { epochId: id, pool: SHARED, periodStart, periodEnd, startBlock, endBlock };
  const ledger = writeLedger({
    ...epoch, mode: "fixed-split", chainId: BigInt(config.chainId), distributor: address, policyHash: hash, minAmount: BigInt(policy.minAmount),
    shares: policy.shares.map(({ account, share }) => ({ account, share: BigInt(share) })),
  });
  const result = computeEpoch(ledger);
  const { root, dataHash, total, payouts } = result;
  await publisher.send({
    to: address,
    data: encodeFunctionData({
      abi: distributorAbi, functionName: "propose", args: [{ ...epoch, root, dataHash, total, recipients: payouts.length, dataURI: LEDGER_AT }],
    }),
  });
  return { ...result, ledger };
}

/** Brings an epoch into its review period. */
async function review(lab: Lab, place: Operated, id: bigint): Promise<Computed> {
  const computed = await propose(lab, place, id);
  const { root, dataHash } = computed;
  await place.attester.send({ to: place.address, data: encodeFunctionData({ abi: distributorAbi, functionName: "attest", args: [id, root, dataHash] }) });
  return computed;
}

async function endEpochs(lab: Lab, rules: Rules): Promise<Examples["ends"]> {
  const { limits: { minClaimWindow: claimWindow }, stranger, watch } = lab;
  const place = await createOperated(lab, rules, { claimWindow });
  const { address, publisher } = place;
  const { payouts, tree, total, ledger } = await review(lab, place, 1n);
  await untilOpen(lab, address, 1n);
  const { account, amount } = present(payouts.find((payout) => payout.amount * 4n === total * 3n), "nobody gets three quarters");
  await stranger.send({
    to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [1n, account, amount, proofFor(tree, account)] }),
  });
  await review(lab, place, 2n);
  const { claimableAt } = await untilOpen(lab, address, 2n);
  await propose(lab, place, 3n);
  await publisher.send({ to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "cancel", args: [3n] }) });
  await watch.untilTime(claimableAt + claimWindow);
  await stranger.send({ to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "close", args: [1n] }) });
  return { address, ledger, claimed: amount };
}

/** The three ends of an epoch, on one page. */
async function showEnds(web: Web, lab: Lab, { address, ledger, claimed }: Examples["ends"]): Promise<void> {
  const link = `/d/${address}`;
  await web.visit("W7", link, async (page) => {
    await mustShowFunds(page, lab, address, EPOCHS * SHARED, claimed);
    await mustShowEpoch(page, { id: 3, look: "cancelled", claimed: "Never opened", timeline: ["Period closed", "Proposed", "Cancelled by the publisher"] });
    await page.goto(link);
    await mustShowEpoch(page, { id: 2, look: "ended", claimed: "0%" });
    await page.goto(link);
    await mustShowEpoch(page, { id: 1, look: "closed", claimed: "75%" });
    await expect(page.getByText("Claimed by 1 recipient", { exact: true })).toBeVisible();

    // Azara doesn't have the ledger of somebody else, and whoever has it can still check the epoch.
    await expect(page.getByText(/^Azara doesn't have the ledger of this epoch, because somebody else computed it\./)).toBeVisible();
    await expect(page.getByRole("link", { name: LEDGER_AT })).toBeVisible();
    await page.getByRole("link", { name: "check it against the chain" }).click();
    await expect(page.getByRole("textbox", { name: "Epoch" })).toHaveValue(`${address}/1`);
    await chooseFile(page, "Ledger file (optional)", "epoch-1.ledger", ledger);
    mustEqual("the verdict about the ledger of another publisher", await recompute(page), "Match");
  });
}

/** Compares where all the money is with what the contract says. */
async function mustShowFunds(page: Page, { client, link }: Lab, address: Address, received: bigint, paid: bigint): Promise<void> {
  const [reserved, available] = await readNow(link, (blockNumber) => {
    const read = { abi: distributorAbi, address, blockNumber } as const;
    return Promise.all([client.readContract({ ...read, functionName: "reserved" }), client.readContract({ ...read, functionName: "available" })]);
  });
  await untilShown(page, "where the funds are", () => readAmounts(sectionOf(page, "Funds")), [received, paid, reserved, available].map((value) => exactText(value, ETH)));
}

async function startReview(lab: Lab, rules: Rules): Promise<Examples["review"]> {
  const place = await createOperated(lab, rules, { reviewPeriod: LONG_REVIEW });
  await review(lab, place, 1n);
  return { ...place, recipient: present(rules.policy.shares[0], "the rules pay nobody").account };
}

async function showReview(web: Web, { address, publisher, attester }: Examples["review"]): Promise<void> {
  await web.visit("W7", `/d/${address}`, async (page) => {
    await expect(page.getByText("Uses a custom publisher", { exact: true })).toBeVisible();
    const control = sectionOf(page, "Who controls this");
    await expect(control.getByText(/Not run by Azara\.$/)).toHaveCount(2);
    for (const { address: operator } of [publisher, attester]) await expect(control.locator(`[title="${getAddress(operator)}"]`)).toBeVisible();
    await expect(sentence(page, /^Every .+, 2 addresses split the pool by fixed shares\.$/)).toBeVisible();
    await mustShowEpoch(page, { id: 1, look: "review", claimed: "Not open yet" });
  });
}

/** Nobody confirms this one. Whoever has the page open sees it come, without loading it again. */
async function showProposal(web: Web, lab: Lab, rules: Rules): Promise<Address> {
  const place = await createOperated(lab, rules, {});
  const { address } = place;
  await web.visit("W7", `/d/${address}`, async (page) => {
    await expect(page.getByText("No epochs yet.")).toBeVisible();
    await expect(page.getByText("Only the publisher of this distributor knows when it will propose the next epoch.")).toBeVisible();
    await propose(lab, place, 1n);
    await mustShowEpoch(page, { id: 1, look: "proposed", claimed: "Not open yet" });
  });
  await lab.watch.until(address, "the proposal expires", ({ last }) => last?.status === "Stale");
  await web.visit("W7", `/d/${address}`, (page) => mustShowEpoch(page, { id: 1, look: "stale", claimed: "Never opened" }));
  await lab.stranger.send({ to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "cancel", args: [1n] }) });
  await web.visit("W7", `/d/${address}`, (page) =>
    mustShowEpoch(page, { id: 1, look: "cancelled", claimed: "Never opened", timeline: ["Period closed", "Proposed", "Cancelled after it had expired"] }));
  return address;
}

/** Azara serves this one. One of two recipients is too late, and that half goes back to the pool. */
async function missWindow(lab: Lab): Promise<Examples["missed"]> {
  const [quick, late] = [newAddress(), newAddress()];
  // Half of the pool is not enough for another epoch, so nothing changes anymore.
  const policy = fixedRules(lab, [quick, late].map((account) => ({ account, share: 1n })), { minPool: (POOL * 3n) / 4n });
  const { address } = await startPaying(lab, NOWHERE, await publishRules(lab, policy), { claimWindow: lab.limits.minClaimWindow });
  await untilOpen(lab, address);
  const { amount, call } = await prepareClaim(lab, address, 1n, quick);
  await lab.stranger.send(call);
  await lab.watch.until(address, "Azara closes epoch 1", ({ last }) => last?.status === "Closed");
  return { address, late, amount };
}

async function showMissed(web: Web, lab: Lab, { address, late, amount }: Examples["missed"]): Promise<void> {
  await web.visit("W7", `/d/${address}`, async (page) => {
    await mustShowFunds(page, lab, address, POOL, amount);
    await expect(page.getByText(/^The pool is below this distributor's minimum of /)).toBeVisible();
    await mustShowEpoch(page, { id: 1, look: "closed", claimed: "50%" });
  });
  await web.visit("W7", `/claim?address=${late}`, async (page) => {
    await untilShown(page, "the payout that nobody claimed", () => readAmounts(rowsOf(page, "Expired")), [exactText(amount, ETH)]);
    await expect(page.getByRole("main").getByText("Nothing to claim right now.")).toBeVisible();
  });
}

/** Azara serves this one as well. Revenue reaches it through a splitter, too. */
async function scheduleEverything(lab: Lab, rules: Rules): Promise<Examples["busy"]> {
  const next = fixedRules(lab, [...rules.policy.shares.map(({ account, share }) => ({ account, share: BigInt(share) })), { account: newAddress(), share: 2n }]);
  const hash = await publishRules(lab, next);
  const { address, issuer } = await startPaying(lab, NOWHERE, rules.hash, {
    reviewPeriod: LONG_REVIEW, splitter: { beneficiary: newAddress(), shareBps: 2_500 },
  });
  await issuer.send({ to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "schedulePolicy", args: [hash] }) });
  await issuer.send({
    to: address, data: encodeFunctionData({ abi: distributorAbi, functionName: "scheduleRoles", args: [newAddress(), newAddress()] }),
  });
  // Nothing is wider than this, and it has no place for a new line.
  await nameDistributor(lab, issuer, address, "W".repeat(40));
  await lab.watch.until(address, "epoch 1 is in review", ({ last }) => last?.status === "Review");
  return { address, issuer };
}

/** An epoch that is open. Everybody can find any of its payouts: page by page, by address, and in a file. */
async function listPayouts(web: Web, lab: Lab): Promise<void> {
  const { ether: { address, policy } } = await lab.payday();
  const payouts = [...splitPool(POOL, policy)].map(([account, amount]) => ({ account, amount })).sort((a, b) => (a.amount > b.amount ? -1 : 1));
  await web.visit("W7", `/d/${address}`, async (page) => {
    await mustShowEpoch(page, { id: 1, look: "open", claimed: null });
    const table = rowsOf(page, "Payouts, the largest first");
    const pages = page.getByRole("navigation", { name: "Pages of payouts" });
    const mustList = (wanted: typeof payouts) => untilShown(page, "the payouts on this page", async () => ({
      accounts: await table.locator("button").evaluateAll((buttons: { title: string }[]) => buttons.map(({ title }) => title)),
      amounts: await readAmounts(table),
    }), { accounts: wanted.map(({ account }) => account), amounts: wanted.map(({ amount }) => exactText(amount, ETH)) });

    for (let from = 0; from < payouts.length; from += ROWS) {
      if (from > 0) await pages.getByRole("link", { name: "Next page" }).click();
      await mustList(payouts.slice(from, from + ROWS));
    }
    await expect(pages.getByRole("link", { name: "Next page" })).toHaveCount(0);
    await pages.getByRole("link", { name: "First page" }).click();
    await mustList(payouts.slice(0, ROWS));

    const search = page.getByRole("search", { name: "Payouts" });
    const find = async (text: string) => {
      await search.getByRole("textbox", { name: "Find an address" }).fill(text);
      await search.getByRole("button", { name: "Search" }).click();
    };
    const last = present(payouts.at(-1), "the rules pay nobody");
    await find(getAddress(last.account));
    await mustList([last]);
    await find(newAddress());
    await expect(page.getByText(/^This address has no payout in this epoch\./)).toBeVisible();
    await find("0x12");
    await expect(search.getByText("An address is 0x and 40 characters, digits or letters from a to f.")).toBeVisible();

    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download CSV" }).click()]);
    const [, ...lines] = (await readFile(await download.path(), "utf8")).trimEnd().split("\r\n");
    const wanted = payouts.map(({ account, amount }) => `${account},${formatAmount(amount, ETH.decimals)},${amount}`);
    mustEqual("the payouts in the file", lines.map((line) => line.split(",").slice(0, 3).join(",")).sort(), wanted.sort());
  });
}
