// W8 to W10: claiming as people do it, for themselves, for somebody else, and with everything that a
// wallet can get wrong. What counts is what the chain says afterwards.
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { Address } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { accountPayoutsResponse } from "@azara/protocol/api";
import { decodeFunctionData, encodeFunctionData, getAddress, multicall3Abi, parseAbi } from "viem";
import type { TransactionReceipt } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import { lowercase } from "../../context.ts";
import { must, mustEqual, present } from "../check.ts";
import { gained, prepareClaim } from "../distributors.ts";
import type { Notes } from "../runner.ts";
import { Wallet } from "../wallets.ts";
import type { Call } from "../wallets.ts";
import { chooseWallet, connect, exactText, readAmounts, sectionOf } from "./pages.ts";
import { hasClaimed, labOf } from "./shared.ts";
import type { Lab, Web } from "./shared.ts";
import { BrowserWallet, WALLET_NAME } from "./wallet.ts";

const DECLINED = "You declined the request. Nothing was sent.";
/** Another network, which the wallet of a visitor may be on. */
const ELSEWHERE = 1;
/** From the click to the receipt. */
const CONFIRMED_WITHIN_MS = 90_000;
const executeAbi = parseAbi(["function execute(address target, bytes data)"]);

type Due = { ether: bigint; dollars: bigint };

const claimLink = (account: Address) => `/claim?address=${account}`;
const claimButton = (page: Page) => page.getByRole("main").getByRole("button", { name: /^Claim all/ });
const rowsOf = (page: Page, group: string) => page.getByRole("table", { name: group }).getByRole("row").filter({ has: page.getByRole("cell") });
const walletOf = (lab: Lab, wallet: Wallet) => new BrowserWallet({ wallet, client: lab.client, chainId: lab.config.chainId });

/** The sums above the button, in ETH and in dollars. */
async function mustOffer(page: Page, { dollar }: Lab, { ether, dollars }: Due): Promise<void> {
  const place = sectionOf(page, "Ready to claim").getByRole("list").first();
  await expect(place).toBeVisible();
  mustEqual("what can be claimed", (await readAmounts(place)).sort(), [exactText(dollars, dollar), exactText(ether, { symbol: "ETH", decimals: 18 })].sort());
}

/** Compares what an account has got in one transaction, to the last unit. */
async function mustPay(lab: Lab, account: Address, receipt: TransactionReceipt, { ether, dollars }: Due): Promise<void> {
  const [inEther, inDollars] = await Promise.all([gained(lab, account, receipt), gained(lab, account, receipt, lab.dollar.address)]);
  mustEqual("what the transaction has paid", { ether: inEther, dollars: inDollars }, { ether, dollars });
}

/** Claims everything on the page, and returns the receipt. */
async function claimAll(page: Page, wallet: BrowserWallet): Promise<TransactionReceipt> {
  await claimButton(page).click();
  await expect(page.getByRole("main").getByText("Confirmed")).toBeVisible({ timeout: CONFIRMED_WITHIN_MS });
  return await wallet.receipt();
}

/** W8 */
export async function claimPayouts(world: Web, notes: Notes): Promise<void> {
  if (world.lab === null) return await claimFirstPayouts(world, notes);
  await Promise.all([claimForSomebody(world, notes), claimForOneself(world, notes)]);
}

/** Somebody without a wallet is owed money, and somebody else pastes the address and pays the gas. */
async function claimForSomebody(world: Web, { evidence, transaction }: Notes): Promise<void> {
  const lab = labOf(world);
  const { wallet: { address }, ...due } = await lab.nextVisitor();
  const payer = walletOf(lab, lab.nextIssuer());
  await world.visit("W8", "/claim", async (page) => {
    await page.getByRole("textbox", { name: "Address", exact: true }).fill(getAddress(address));
    await page.getByRole("button", { name: "Show payouts" }).click();
    await expect(page).toHaveURL(claimLink(address));
    await mustOffer(page, lab, due);
    await sectionOf(page, "Ready to claim").getByRole("button", { name: "Connect wallet" }).click();
    await chooseWallet(page);
    await expect(page.getByText(`You pay the gas. The funds go to ${address}.`)).toBeVisible();
    const receipt = await claimAll(page, payer);
    transaction(receipt.transactionHash);
    await mustPay(lab, address, receipt, due);
    await expect(rowsOf(page, "Claimed")).toHaveCount(2);
    evidence({ paidForSomebody: { account: address, ...due } });
  }, { wallet: payer });
}

/** The page finds the payouts of the connected wallet by itself, and still knows it after a reload. */
async function claimForOneself(world: Web, { evidence, transaction }: Notes): Promise<void> {
  const lab = labOf(world);
  const { wallet, ...due } = await lab.nextVisitor();
  await lab.giveGas(wallet.address);
  const own = walletOf(lab, wallet);
  await world.visit("W8", "/claim", async (page) => {
    await connect(page);
    await mustOffer(page, lab, due);
    await expect(sectionOf(page, "Ready to claim").getByRole("definition").filter({ hasText: /^Your wallet$/ })).toBeVisible();
    const receipt = await claimAll(page, own);
    transaction(receipt.transactionHash);
    await mustPay(lab, wallet.address, receipt, due);
    await expect(rowsOf(page, "Claimed")).toHaveCount(2);
    await lab.api.until(`/v1/accounts/${wallet.address}/payouts?status=claimed`, accountPayoutsResponse, "both payouts are claimed", ({ items }) => items.length === 2);
    await page.reload();
    await expect(rowsOf(page, "Claimed")).toHaveCount(2);
    await expect(page.getByRole("main").getByText("Nothing to claim right now.")).toBeVisible();
    mustEqual("what the wallet was asked for", own.asked, ["eth_requestAccounts", "eth_sendTransaction"]);
    evidence({ paidForOneself: { account: wallet.address, ...due } });
  }, { wallet: own });
}

/** In production the wallets of the first payout look at it, and claim what is still there. Nothing else is signed. */
async function claimFirstPayouts({ api, canary, client, config, log, signal, visit }: Web, { evidence, transaction }: Notes): Promise<void> {
  const link = { chainId: config.chainId, client, signal, pollMs: 1_000, height: 0n };
  const multicall = lowercase(present(client.chain?.contracts?.multicall3, "this chain has no Multicall3").address);
  const seen: { account: Address; claimed: number; claimable: number }[] = [];
  must(canary.length > 0, "CANARY_MNEMONIC is missing, and without it nobody here is owed anything");
  for (const account of canary.map((signer) => new Wallet(signer, link))) {
    const { address } = account;
    const ask = async (status: string) => (await api.get(`/v1/accounts/${address}/payouts?limit=100&status=${status}`, accountPayoutsResponse)).items;
    const [claimed, claimable] = [await ask("claimed"), await ask("claimable")];
    must(claimed.length + claimable.length > 0, `the first payout has nothing for ${address}`);
    const wallet = new BrowserWallet({ wallet: account, client, chainId: config.chainId, review: (call) => onlyClaims(call, multicall, address) });
    await visit("W8", claimLink(address), async (page) => {
      if (claimed.length > 0) await expect(rowsOf(page, "Claimed").first()).toBeVisible();
      await connect(page);
      if (claimable.length === 0) return;
      transaction((await claimAll(page, wallet)).transactionHash);
    }, { wallet });
    seen.push({ account: address, claimed: claimed.length, claimable: claimable.length });
  }
  log.info({ seen }, "looked at the first payout");
  evidence({ seen });
}

/** Lets nothing through but claims that pay this account. */
export function onlyClaims(call: Call, multicall: Address, account: Address): Call {
  const { to, data = "0x", value = 0n } = call;
  must(to === multicall && value === 0n, `the website asks for a transaction to ${to ?? "a new contract"} with ${value} wei`);
  const { functionName, args } = decodeFunctionData({ abi: multicall3Abi, data });
  must(functionName === "aggregate3", `the website asks for ${functionName}`);
  for (const { callData } of args[0]) {
    const claim = decodeFunctionData({ abi: distributorAbi, data: callData });
    must(claim.functionName === "claim" && lowercase(claim.args[1]) === account, `the website asks for ${claim.functionName}, and not for a claim of ${account}`);
  }
  return call;
}

/** W9 */
export async function claimWhatWorks(world: Web, notes: Notes): Promise<void> {
  await Promise.all([claimForContract(world, notes), loseRace(world, notes)]);
}

/** A contract that rejects ETH gets its dollars, and its owner sends the ETH to another address. */
async function claimForContract(world: Web, { evidence, transaction }: Notes): Promise<void> {
  const lab = labOf(world);
  const [{ ether }, contract] = await Promise.all([lab.payday(), lab.nextContract()]);
  const payer = walletOf(lab, lab.nextIssuer());
  await world.visit("W9", claimLink(contract.address), async (page) => {
    await connect(page);
    const refused = rowsOf(page, "Ready to claim").filter({ hasText: "The receiving address rejected the transfer. Claim to another address instead." });
    await expect(refused).toHaveCount(1);
    await expect(refused).toContainText(ether.name);
    const receipt = await claimAll(page, payer);
    transaction(receipt.transactionHash);
    await mustPay(lab, contract.address, receipt, { ether: 0n, dollars: contract.dollars });
    await expect(rowsOf(page, "Claimed")).toHaveCount(1);
    await expect(refused).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Claim to another address" })).toHaveCount(0);
  }, { wallet: payer });
  mustEqual("whether the ETH was claimed", await hasClaimed(lab, ether.address, contract.address), false);

  const receiver = privateKeyToAddress(generatePrivateKey());
  const owner = new BrowserWallet({
    wallet: contract.owner, client: lab.client, chainId: lab.config.chainId, address: contract.address,
    review: ({ to, data = "0x" }) => ({
      to: contract.address, data: encodeFunctionData({ abi: executeAbi, functionName: "execute", args: [present(to, "this wallet creates no contracts"), data] }),
    }),
  });
  await world.visit("W9", "/claim", async (page) => {
    await connect(page);
    await page.getByRole("button", { name: "Claim to another address" }).click();
    const dialog = page.getByRole("dialog", { name: "Claim to another address" });
    const field = dialog.getByRole("textbox", { name: "Receiving address" });
    const send = dialog.getByRole("button", { name: "Claim to this address" });
    await field.fill(ether.address);
    await send.click();
    await expect(field).toHaveAttribute("aria-invalid", "true");
    mustEqual("the transactions to the distributor itself", owner.count, 0);
    await field.fill(receiver);
    await send.click();
    await expect(dialog).toBeHidden({ timeout: CONFIRMED_WITHIN_MS });
    const receipt = await owner.receipt();
    transaction(receipt.transactionHash);
    mustEqual("what the other address has got", await gained(lab, lowercase(receiver), receipt), contract.ether);
    await expect(rowsOf(page, "Claimed").filter({ hasText: "Sent to" })).toHaveCount(1);
  }, { wallet: owner });
  mustEqual("whether the ETH was claimed", await hasClaimed(lab, ether.address, contract.address), true);
  evidence({ contract: contract.address, sentTo: receiver });
}

/** Somebody else claims one of two payouts while the wallet still waits for a yes. The other one is paid all the same. */
async function loseRace(world: Web, { evidence, transaction }: Notes): Promise<void> {
  const lab = labOf(world);
  const [{ wallet, ...due }, { dollars }] = await Promise.all([lab.nextVisitor(), lab.payday()]);
  await lab.giveGas(wallet.address);
  const own = walletOf(lab, wallet);
  const { call } = await prepareClaim(lab, dollars.address, 1n, wallet.address);
  const rival = lab.nextIssuer();
  own.whileAsked = async (method) => {
    if (method === "eth_sendTransaction") transaction((await rival.send(call)).transactionHash);
  };
  await world.visit("W9", "/claim", async (page) => {
    await connect(page);
    await mustOffer(page, lab, due);
    const receipt = await claimAll(page, own);
    transaction(receipt.transactionHash);
    await mustPay(lab, wallet.address, receipt, { ether: due.ether, dollars: 0n });
    await expect(page.getByText("Claimed 1 of 2 payouts")).toBeVisible();
    await expect(rowsOf(page, "Claimed")).toHaveCount(2);
  }, { wallet: own });
  mustEqual("whether the dollars were claimed", await hasClaimed(lab, dollars.address, wallet.address), true);
  evidence({ race: wallet.address });
}

/** W10 */
export async function declineEverything(world: Web, { evidence }: Notes): Promise<void> {
  const lab = labOf(world);
  const { wallet } = await lab.nextVisitor();
  await lab.giveGas(wallet.address);
  const own = walletOf(lab, wallet);
  own.chainId = ELSEWHERE;
  own.networks.clear();
  await world.visit("W10", "/claim", async (page) => {
    own.isDeclining = true;
    await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect a wallet" });
    await dialog.getByRole("button", { name: WALLET_NAME }).click();
    await expect(dialog.getByText(DECLINED)).toBeVisible();
    own.isDeclining = false;
    await chooseWallet(page);

    await expect(page.getByRole("banner").getByRole("button", { name: "Wrong network" })).toBeVisible();
    const panel = sectionOf(page, "Ready to claim");
    await expect(panel.getByText("Switch to Robinhood Chain to continue.")).toBeVisible();
    await expect(claimButton(page)).toHaveCount(0);
    own.isDeclining = true;
    await panel.getByRole("button", { name: "Switch network" }).click();
    await expect(panel.getByText(DECLINED)).toBeVisible();
    own.isDeclining = false;
    // The wallet doesn't know this network, so the page has to describe it first.
    await panel.getByRole("button", { name: "Switch network" }).click();
    await expect(claimButton(page)).toBeVisible();
    mustEqual("the network of the wallet", own.chainId, lab.config.chainId);

    own.isDeclining = true;
    await claimButton(page).click();
    await expect(page.getByRole("main").getByText(DECLINED)).toBeVisible();
    must(own.asked.at(-1) === "eth_sendTransaction", "the wallet was never asked for the claim");
    await expect(claimButton(page)).toBeEnabled();
  }, { wallet: own });
  const { ether, dollars } = await lab.payday();
  const states = await Promise.all([hasClaimed(lab, ether.address, wallet.address), hasClaimed(lab, dollars.address, wallet.address)]);
  mustEqual("what the chain says", { sent: await lab.client.getTransactionCount({ address: wallet.address }), claimed: states }, { sent: 0, claimed: [false, false] });
  evidence({ account: wallet.address, asked: own.asked });
}
