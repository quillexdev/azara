// What the autopilot does in a browser, on small pages that have the words of docs/08 and nothing
// else. Whether the real pages have them too is a matter for the suite `web`.
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { deployAzara, ISSUER } from "@azara/chain/testing/azara";
import type { Azara } from "@azara/chain/testing/azara";
import { proofFor } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { encodeFunctionData, toHex } from "viem";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { isPreview, PREVIEW_COOKIE } from "../../../../apps/web/lib/preview.ts";
import { SECRET } from "../testing/environment.ts";
import { startServer } from "../testing/server.ts";
import type { TestServer } from "../testing/server.ts";
import { log, newAddress } from "../testing/setup.ts";
import { claimOnSite, recomputeOnSite } from "./browser.ts";
import { NeedsAgent } from "./steps.ts";

const RECIPIENT = 5;
const HASH: Hex = `0x${"11".repeat(32)}`;

/** React brings a page to life a moment after it has loaded. It leaves a mark on every button, and a click before that gets lost. */
const COME_TO_LIFE = "const bringToLife = (id, onclick) => setTimeout(() => Object.assign(document.getElementById(id), { onclick, __reactProps$test: {} }), 500);";

/** Finds wallets as a real site does, and shows what was claimed before from the start. */
const claimPage = (call: { to: Address; data: Hex; value?: Hex }) => `<!DOCTYPE html>
<button id="connect">Connect wallet</button> <div id="wallets"></div> <h2>Claimed</h2> <div id="payouts"></div>
<script>
  ${COME_TO_LIFE}
  const [payouts, list, found] = [document.getElementById("payouts"), document.getElementById("wallets"), new Map()];
  addEventListener("eip6963:announceProvider", ({ detail }) => found.set(detail.info.uuid, detail));
  dispatchEvent(new Event("eip6963:requestProvider"));
  const button = (place, text, onclick) => place.append(Object.assign(document.createElement("button"), { textContent: text, onclick }));
  bringToLife("connect", () => {
    for (const { info, provider } of found.values()) button(list, info.name, async () => {
      const [from] = await provider.request({ method: "eth_requestAccounts" });
      const chainId = await provider.request({ method: "eth_chainId" });
      const block = await provider.request({ method: "eth_blockNumber", params: [] });
      if (chainId === "0xb626" && Number(block) > 0) button(payouts, "Claim all", async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        await provider.request({ method: "eth_sendTransaction", params: [{ from, ...${JSON.stringify(call)} }] });
      });
    });
  });
</script>`;

/** Computes for a moment, and then says what the test wants to hear, once in words and once in a drawing, as the site does. */
const epochPage = (answer: string) => `<!DOCTYPE html>
<button id="recompute">Recompute</button> <p class="result"></p> <svg><text class="result" y="20"></text></svg>
<script>
  ${COME_TO_LIFE}
  const show = () => document.querySelectorAll(".result").forEach((place) => { place.textContent = ${JSON.stringify(answer)}; });
  bringToLife("recompute", () => setTimeout(show, 300));
</script>`;

let chain: TestChain;
let azara: Azara;
let distributor: Address;
let claim: Hex;
let amount: bigint;
let web: TestServer;
let page: string;
let visited: string[];

beforeAll(async () => {
  chain = await startChain();
  azara = await deployAzara(chain);
  web = await startServer(({ url = "", headers: { cookie = "" } }) => {
    visited.push(url);
    const isOpen = isPreview(SECRET, new Map(cookie.split("; ").map((pair) => pair.split("=") as [string, string])).get(PREVIEW_COOKIE));
    return { body: isOpen ? page : "<!DOCTYPE html>We are opening soon." };
  });
  const startAt = (await chain.now()) - 100n;
  ({ address: distributor } = await azara.createDistributor({ policyHash: HASH, startAt }));
  await chain.send(ISSUER, distributor, "0x", 1_000n);
  const shares = [chain.address(RECIPIENT), newAddress()].sort().map((account) => ({ account, share: 1n }));
  const epoch = await azara.propose(distributor, { epochId: 1n, policyHash: HASH, periodStart: startAt, periodEnd: startAt + 60n, pool: 1_000n, shares });
  await azara.attest(distributor, 1n, epoch);
  await chain.wait(20);
  const account = chain.address(RECIPIENT);
  amount = epoch.payouts.find((payout) => payout.account === account)?.amount ?? 0n;
  claim = encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [1n, account, amount, proofFor(epoch.tree, account)] });
});
afterAll(() => {
  web.stop();
  chain.stop();
});
beforeEach(() => {
  visited = [];
});

const site = () => ({ url: web.url, secret: SECRET, log, signal: new AbortController().signal });
const claimer = () => ({ account: chain.account(RECIPIENT), chainId: 46_630, client: chain.reader });

it("signs nothing but claims, whatever the site asks for", async () => {
  const stranger = newAddress();
  page = claimPage({ to: stranger, data: claim });
  const toStranger = claimOnSite(site(), claimer(), distributor);
  await expect(toStranger).rejects.toBeInstanceOf(NeedsAgent);
  await expect(toStranger).rejects.toThrow(`The website asked for a transaction to ${stranger} with 0 wei.`);
  page = claimPage({ to: distributor, data: claim, value: toHex(7n) });
  await expect(claimOnSite(site(), claimer(), distributor)).rejects.toThrow(`The website asked for a transaction to ${distributor} with 7 wei.`);
  expect(await chain.client.getTransactionCount({ address: chain.address(RECIPIENT) })).toBe(0);
});

it("claims with a wallet that the page finds by itself", async () => {
  page = claimPage({ to: distributor, data: claim });
  const before = await chain.client.getBalance({ address: chain.address(RECIPIENT) });
  const hash = await claimOnSite(site(), claimer(), distributor);
  expect(visited).toContain("/claim");
  const { status, gasUsed, effectiveGasPrice } = await chain.client.getTransactionReceipt({ hash });
  expect(status).toBe("success");
  expect(await chain.client.getBalance({ address: chain.address(RECIPIENT) })).toBe(before + amount - gasUsed * effectiveGasPrice);
});

it("believes what the page says about an epoch", async () => {
  page = epochPage("Match");
  await recomputeOnSite(site(), distributor, 1n);
  expect(visited).toContain(`/d/${distributor}/epochs/1`);
  page = epochPage("No match");
  const mismatch = recomputeOnSite(site(), distributor, 1n);
  await expect(mismatch).rejects.toBeInstanceOf(NeedsAgent);
  await expect(mismatch).rejects.toThrow(`The website reached another root for epoch 1 of ${distributor}.`);
});

it("ends with the program", async () => {
  page = epochPage("");
  const stop = new AbortController();
  const waiting = recomputeOnSite({ ...site(), signal: stop.signal }, distributor, 1n);
  setTimeout(() => {
    stop.abort(new Error("stopped"));
  }, 2_000);
  await expect(waiting).rejects.toThrow();
});
