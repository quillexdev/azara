// Uses the website as a visitor does, with a wallet that this process holds. The key never enters
// the page, which only gets addresses, answers of the RPC, and hashes of transactions.
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import type { Address, Hex } from "@azara/protocol";
import type { Logger } from "@azara/shared";
import { toHex } from "viem";
import type { LocalAccount, PublicClient } from "viem";
import { z } from "zod";
import { PREVIEW_COOKIE, signPreview } from "../../../../apps/web/lib/preview.ts";
import { Wallet } from "../acceptance/wallets.ts";
import { untilAlive } from "../acceptance/web/visits.ts";
import { lowercase } from "../context.ts";
import { NeedsAgent } from "./steps.ts";

const WALLET_NAME = "Azara test wallet";
/** The site looks for new payouts on its own, and the indexer may be a little behind. */
const PATIENCE_MS = 90_000;

/** The secret opens the site while it is still closed. */
export type Site = { url: string; secret: string; log: Logger; signal: AbortSignal };
export type Claimer = { account: LocalAccount; chainId: number; client: PublicClient };

/**
 * Connects a wallet on the page for claims, and presses `Claim all`. Returns the transaction that
 * this led to. Fails with NeedsAgent when the page asks for any other transaction.
 */
export async function claimOnSite(site: Site, { account, chainId, client }: Claimer, distributor: Address): Promise<Hex> {
  const wallet = new Wallet(account, { chainId, client, signal: site.signal, pollMs: 1_000, height: 0n });
  const allowed = [distributor, lowercase(client.chain?.contracts?.multicall3?.address ?? "")];
  const claim = Promise.withResolvers<Hex>();
  claim.promise.catch(() => undefined); // the page can fail before anybody waits for this
  const sign = async (request: unknown): Promise<Hex> => {
    const { to, data, value } = transaction.parse(request);
    if (!allowed.includes(to) || BigInt(value) !== 0n) throw new NeedsAgent(`The website asked for a transaction to ${to} with ${BigInt(value)} wei.`);
    return (await wallet.send({ to, data })).transactionHash;
  };
  const answer = async (method: string, params: readonly unknown[]): Promise<unknown> => {
    switch (method) {
      case "eth_accounts":
      case "eth_requestAccounts":
        return [wallet.address];
      case "eth_chainId":
        return toHex(chainId);
      case "eth_sendTransaction": {
        const signing = sign(params[0]);
        signing.then(claim.resolve, claim.reject);
        return await signing;
      }
      default:
        return await client.request({ method, params } as never);
    }
  };
  return await visit(site, "/claim", async (page) => {
    await page.getByRole("button", { name: "Connect wallet" }).first().click();
    await page.getByRole("button", { name: WALLET_NAME }).click();
    await page.getByRole("button", { name: "Claim all" }).first().click();
    // The page may show older payouts as claimed, so this one is known by its transaction.
    const hash = await Promise.race([claim.promise, sleep(PATIENCE_MS, null, { ref: false })]);
    if (hash === null) throw new Error("the site did not ask for a transaction");
    await page.getByText("Claimed", { exact: true }).first().waitFor();
    return hash;
  }, answer);
}

/** Lets the browser compute an epoch again. Fails unless the page says that it matches the chain. */
export async function recomputeOnSite(site: Site, distributor: Address, epoch: bigint): Promise<void> {
  await visit(site, `/d/${distributor}/epochs/${epoch}`, async (page) => {
    await page.getByRole("button", { name: "Recompute" }).first().click();
    const [match, noMatch] = [page.getByText("Match", { exact: true }), page.getByText("No match", { exact: true })];
    await match.or(noMatch).first().waitFor();
    // The page says it in words and next to the drawing of the epoch, so there can be two.
    if ((await noMatch.count()) > 0) throw new NeedsAgent(`The website reached another root for epoch ${epoch} of ${distributor}.`);
  });
}

const transaction = z.object({
  to: z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(lowercase),
  data: z.string().regex(/^0x[0-9a-fA-F]*$/).transform((data) => data as Hex).default("0x"),
  value: z.string().default("0x0"),
});

/** Announces a wallet as EIP-6963 asks, and hands every request to this process. Runs in the page before anything else. */
const ANNOUNCE = `(() => {
  const provider = { on() {}, removeListener() {}, request: ({ method, params }) => window.azaraWallet(method, params ?? []) };
  const icon = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'/%3E";
  const detail = Object.freeze({ info: { uuid: crypto.randomUUID(), name: ${JSON.stringify(WALLET_NAME)}, icon, rdns: "azara.test" }, provider });
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
})();`;

type AnswerWallet = (method: string, params: readonly unknown[]) => Promise<unknown>;

async function visit<T>(site: Site, path: string, use: (page: Page) => Promise<T>, answer?: AnswerWallet): Promise<T> {
  return await withBrowser(site, async (context) => {
    if (answer !== undefined) {
      await context.exposeFunction("azaraWallet", answer);
      await context.addInitScript(ANNOUNCE);
    }
    const page = await context.newPage();
    await page.goto(path);
    try {
      await untilAlive(page, site.signal);
      return await use(page);
    } catch (error) {
      const text = await page.innerText("body", { timeout: 1_000 }).catch(() => "nothing");
      site.log.warn({ path, text: text.slice(0, 2_000) }, "what the page showed when it did not go on");
      throw error;
    }
  });
}

/** Opens a browser, which is gone afterwards, whatever happens. Without the secret it sees what everybody sees. */
export async function withBrowser<T>(
  { url, secret, signal }: Pick<Site, "url" | "signal"> & { secret: string | null }, use: (context: BrowserContext) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const browser = await chromium.launch();
  const close = () => void browser.close();
  signal.addEventListener("abort", close, { once: true });
  try {
    const context = await browser.newContext({ baseURL: url });
    context.setDefaultTimeout(PATIENCE_MS);
    if (secret !== null) await context.addCookies([{ name: PREVIEW_COOKIE, value: signPreview(secret), url, httpOnly: true }]);
    return await use(context);
  } finally {
    signal.removeEventListener("abort", close);
    await browser.close();
  }
}
