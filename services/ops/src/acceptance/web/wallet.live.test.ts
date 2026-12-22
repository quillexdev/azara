// The wallet of the suite, asked by a small page as real pages do it.
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import type { Hex } from "@azara/protocol";
import { chromium } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import { recoverTypedDataAddress, toHex } from "viem";
import { afterAll, beforeAll, expect, it } from "vitest";
import { newAccount, newAddress } from "../../testing/setup.ts";
import { lowercase } from "../../context.ts";
import { Wallet } from "../wallets.ts";
import { BrowserWallet, WALLET_NAME } from "./wallet.ts";
import type { BrowserWalletOptions } from "./wallet.ts";

const HOME = 46_630;
const FIND_WALLET = `new Promise((resolve) => {
  addEventListener("eip6963:announceProvider", ({ detail }) => {
    window.found = detail;
    window.heard = [];
    detail.provider.on("chainChanged", (chainId) => window.heard.push(chainId));
    resolve(detail.info.name);
  });
  dispatchEvent(new Event("eip6963:requestProvider"));
})`;

let chain: TestChain;
let browser: Browser;

beforeAll(async () => {
  [chain, browser] = await Promise.all([startChain(), chromium.launch()]);
});
afterAll(async () => {
  await browser.close();
  chain.stop();
});

async function open(change: Partial<BrowserWalletOptions> = {}) {
  const account = newAccount();
  await chain.client.setBalance({ address: account.address, value: 10n ** 18n });
  const link = { chainId: HOME, client: chain.reader, signal: new AbortController().signal, pollMs: 20, height: 0n };
  const wallet = new BrowserWallet({ wallet: new Wallet(account, link), client: chain.reader, chainId: HOME, ...change });
  const context = await browser.newContext();
  await wallet.install(context);
  const page = await context.newPage();
  await page.goto("data:text/html,<!DOCTYPE html><title>Shop</title>");
  expect(await page.evaluate(FIND_WALLET)).toBe(WALLET_NAME);
  return { wallet, page, ask: (method: string, ...params: unknown[]) => ask(page, method, params) };
}

/** What the provider answers, or the code of its error. */
const ask = (page: Page, method: string, params: unknown[]): Promise<unknown> =>
  page.evaluate(`window.found.provider.request(${JSON.stringify({ method, params })}).catch(({ code, message }) => ({ code, message }))`);
const sentBy = ({ address }: BrowserWallet) => chain.client.getTransactionCount({ address });

it("shows its account only after a yes, and forgets the page when it is told to", async () => {
  const { wallet, ask: say } = await open();
  expect(await say("eth_accounts")).toEqual([]);
  wallet.isDeclining = true;
  expect(await say("eth_requestAccounts")).toMatchObject({ code: 4001 });
  expect(await say("eth_accounts")).toEqual([]);
  wallet.isDeclining = false;
  expect(await say("eth_requestAccounts")).toEqual([wallet.address]);
  expect(await say("eth_accounts")).toEqual([wallet.address]);
  await say("wallet_revokePermissions", { eth_accounts: {} });
  expect(await say("eth_accounts")).toEqual([]);
  expect(wallet.asked).toEqual(["eth_requestAccounts", "eth_requestAccounts"]);
});

it("sends what the page asks for, and nothing after a no", async () => {
  const { wallet, ask: say } = await open();
  const to = newAddress();
  const request = { from: wallet.address, to, value: toHex(7n), gas: toHex(50_000n) };
  wallet.isDeclining = true;
  expect(await say("eth_sendTransaction", request)).toMatchObject({ code: 4001 });
  expect([await sentBy(wallet), wallet.count]).toEqual([0, 0]);
  wallet.isDeclining = false;
  const hash = await say("eth_sendTransaction", request);
  const { transactionHash, status } = await wallet.receipt();
  expect([transactionHash, status]).toEqual([hash, "success"]);
  expect(await chain.client.getBalance({ address: to })).toBe(7n);
  expect((await chain.client.getTransaction({ hash: transactionHash })).gas).toBe(50_000n);
});

it("sends nothing for another account, on another network, or against its rules", async () => {
  const { wallet, ask: say } = await open({ review: () => { throw new Error("only claims"); } });
  const request = { from: wallet.address, to: newAddress(), value: toHex(7n) };
  expect(await say("eth_sendTransaction", { ...request, from: newAddress() })).toMatchObject({ message: expect.stringContaining("not the account") as string });
  expect(await say("eth_sendTransaction", request)).toMatchObject({ message: "only claims" });
  await expect(wallet.receipt()).rejects.toThrow("only claims");
  wallet.chainId = 1;
  expect(await say("eth_sendTransaction", request)).toMatchObject({ message: expect.stringContaining("to a wallet on network 1") as string });
  expect(await sentBy(wallet)).toBe(0);
});

it("goes to a network that it knows, and wants to hear more about any other", async () => {
  const { wallet, page, ask: say } = await open();
  wallet.chainId = 1;
  wallet.networks.delete(HOME);
  expect(await say("eth_chainId")).toBe("0x1");
  expect(await say("wallet_switchEthereumChain", { chainId: toHex(HOME) })).toMatchObject({ code: 4902 });
  const network = { chainId: toHex(HOME), chainName: "Robinhood Chain Testnet", rpcUrls: ["https://rpc.example"], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 } };
  expect(await say("wallet_addEthereumChain", { ...network, rpcUrls: [] })).toMatchObject({ code: -32_603 });
  expect(await say("wallet_addEthereumChain", network)).toBeNull();
  expect(await say("eth_chainId")).toBe(toHex(HOME));
  expect(await page.evaluate("window.heard")).toEqual([toHex(HOME)]);
});

it("signs typed data with its own key", async () => {
  const { wallet, ask: say } = await open();
  const domain = { name: "Azara", version: "1", chainId: HOME, verifyingContract: newAddress() };
  const types = { Profile: [{ name: "name", type: "string" }, { name: "nonce", type: "uint256" }] };
  const json = JSON.stringify({
    domain, primaryType: "Profile", message: { name: "Fig", nonce: "3" },
    types: { ...types, EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }] },
  });
  const signature = await say("eth_signTypedData_v4", wallet.address, json) as Hex;
  const signer = await recoverTypedDataAddress({ domain, types, primaryType: "Profile", message: { name: "Fig", nonce: 3n }, signature });
  expect(lowercase(signer)).toBe(wallet.address);
  expect(wallet.signed.map(({ message }) => message)).toEqual([{ name: "Fig", nonce: "3" }]);
});

it("reads the chain for the page, and does nothing that it doesn't know", async () => {
  const { ask: say } = await open();
  expect(Number(await say("eth_blockNumber"))).toBeGreaterThanOrEqual(0);
  expect(await say("wallet_requestPermissions", { eth_accounts: {} })).toMatchObject({ code: 4200 });
  expect(await say("eth_sign", "0x", "0x")).toMatchObject({ code: 4200 });
});
