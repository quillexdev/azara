// W5 when Azara's publisher releases the splitter in the same second, on a private chain with the real contracts.
import { startChain } from "@azara/chain/testing/anvil";
import type { TestChain } from "@azara/chain/testing/anvil";
import { deployAzara } from "@azara/chain/testing/azara";
import { splitterAbi } from "@azara/protocol/abi";
import { chromium } from "@playwright/test";
import type { Browser } from "@playwright/test";
import { encodeFunctionData } from "viem";
import { afterAll, beforeAll, expect, it } from "vitest";
import { present } from "../check.ts";
import { readSums, release } from "./wizard.ts";

const [SOMEBODY_ELSE, BENEFICIARY] = [5, 6];

let chain: TestChain;
let browser: Browser;

beforeAll(async () => {
  chain = await startChain();
  browser = await chromium.launch();
});
afterAll(async () => {
  chain.stop();
  await browser.close();
});

it("goes on when somebody else was faster, and asks the chain whether the money has arrived", async () => {
  const azara = await deployAzara(chain);
  const asset = await azara.deployToken("StagingUSD");
  const { address: distributor, splitter: made } = await azara.createDistributor({
    policyHash: `0x${"01".repeat(32)}`, startAt: await chain.now(), asset, splitter: { beneficiary: chain.address(BENEFICIARY), shareBps: 1_250 },
  });
  const splitter = present(made, "there is no splitter");
  await azara.mint(asset, splitter, 100_000n);

  /** Presses the button of a page that answers with these words. */
  const press = async (...answers: string[]) => {
    const page = await browser.newPage();
    const news = answers.map((text) => `<p>${text}</p>`).join("");
    await page.setContent(`<button onclick="document.body.insertAdjacentHTML('beforeend', '${news}')">Release</button>`);
    await release(page, page.getByRole("button", { name: "Release" }));
    await page.close();
  };
  const link = { chainId: 46_630, client: chain.client, signal: new AbortController().signal, pollMs: 20, height: 0n };
  const read = () => readSums({ client: chain.client, link }, splitter, distributor, asset);

  await press("Released the funds");
  expect(await read()).toEqual({ received: 0n, shared: 0n, owed: 0n, arrived: 0n });
  await chain.send(SOMEBODY_ELSE, splitter, encodeFunctionData({ abi: splitterAbi, functionName: "release" }));
  // The site says it below the table, and also in a message when the transaction was sent in vain.
  await press("There is nothing to release right now.", "There is nothing to release right now.");
  expect(await read()).toEqual({ received: 100_000n, shared: 12_500n, owed: 87_500n, arrived: 12_500n });
});
