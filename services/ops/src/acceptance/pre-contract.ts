// What has to be right while there are no contracts yet. After this only the owner's money is
// missing, and nobody looks again before it arrives. See docs/12 section 4. When these contracts
// follow older ones, everything goes on working for those in the meantime. See D-107 and D-108.
import { createReader } from "@azara/chain/clients";
import { formatAmount } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { configResponse, distributorsResponse, launchResponse, statusResponse } from "@azara/protocol/api";
import { pause } from "@azara/shared";
import { getAddress } from "viem";
import type { PublicClient } from "viem";
import type { z } from "zod";
import { withBrowser } from "../autopilot/browser.ts";
import { opsVariables } from "../autopilot/context.ts";
import { readBeats, whyNotAlive } from "../autopilot/services.ts";
import type { Outcome, Run } from "../command.ts";
import backup from "../commands/backup.ts";
import { lowercase, operatorsOf } from "../context.ts";
import { planContracts } from "../contracts/plan.ts";
import { PUBLISHED } from "../contracts/published.ts";
import { lastRun } from "../jobs/runs.ts";
import { createApi } from "./api.ts";
import type { Api } from "./api.ts";
import { must, mustEqual, present } from "./check.ts";
import { crawl, findBroken, PAGES } from "./content/crawl.ts";
import { EVERYWHERE, runScenarios, stageOf, TEST_NETWORKS } from "./runner.ts";
import type { Notes, Scenario } from "./runner.ts";
import { lookAround } from "./web/look.ts";

type EarlyRun = Run<z.infer<z.ZodObject<typeof opsVariables>>>;

/** The services that have nothing to do before there is a factory. */
const WAITING = ["indexer", "publisher", "attester"];
const ANSWER_WITHIN_MS = 20_000;
const NEW_BLOCK_WITHIN_MS = 60_000;
const LOOK_EVERY_MS = 1_000;
const PAGE_WITHIN_MS = 60_000;
const NOT_YET = "Contracts aren't live on this network yet.";
const hasOlderContracts = ({ env }: EarlyRun): boolean => env.OLDER_FACTORIES.length > 0;

type Rpc = { host: string; client: PublicClient };
type Early = { run: EarlyRun; api: Api; treasury: Address; rpcs: readonly Rpc[] };

async function findServices({ run, api }: Early, { evidence }: Notes): Promise<void> {
  const { env, database: { db }, signal } = run;
  const isAtWork = hasOlderContracts(run);
  const { status: ready } = await fetch(`${env.PUBLIC_API_URL}/readyz`, { signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_WITHIN_MS)]) });
  mustEqual("the answer of the API about itself", ready, 200);
  const beats = await readBeats(db);
  mustEqual("what is wrong with the services", [...WAITING, "ops"].flatMap((name) => whyNotAlive(beats, name, env.APP_COMMIT) ?? []), []);
  mustEqual("what the services do", WAITING.map((name) => beats.get(name)?.detail.state), WAITING.map(() => (isAtWork ? "working" : "awaiting_contracts")));
  // The factory names both for good, so they have to hold the keys of the addresses that it gets.
  const { publisher, attester } = operatorsOf(env);
  mustEqual("the wallets of the operators", ["publisher", "attester"].map((name) => beats.get(name)?.detail.wallet), [publisher, attester]);

  const status = await api.get("/v1/status", statusResponse);
  mustEqual("the contracts on the status page", status.contractsReady, false);
  mustEqual("the services on the status page", Object.fromEntries(status.services.map(({ name, state }) => [name, state])), {
    api: "ok", ...Object.fromEntries(WAITING.map((name) => [name, isAtWork ? "ok" : "waiting"])),
  });
  mustEqual("the versions of the services", [...new Set(status.services.map(({ version }) => version))], [env.APP_COMMIT]);
  evidence({ version: env.APP_COMMIT, overall: status.overall, publisher, attester });
}

/** The address follows from the first transaction of the Treasury, so the Treasury must not have sent any. */
async function announceFactory({ run, api, treasury, rpcs }: Early, { evidence }: Notes): Promise<void> {
  const { env } = run;
  const planned = planContracts(env.APP_ENV, treasury);
  const [factory] = planned;
  // Whoever compares a website with the repository has to find this one there. The workbench can
  // play staging too, with wallets of its own that no file names.
  if (env.APP_ENV !== "rehearsal" && new URL(env.PUBLIC_API_URL).hostname !== "127.0.0.1") {
    const { website, api: publicApi, wallets, contracts } = PUBLISHED[env.APP_ENV];
    mustEqual(`the file deployments/${env.CHAIN_ID}.json`, { website, api: publicApi, wallets, contracts }, {
      website: env.WEB_URL, api: env.PUBLIC_API_URL, wallets: { treasury, ...operatorsOf(env) },
      contracts: Object.fromEntries(planned.map(({ name, address }) => [name, address])),
    });
  }
  const [config, { items }] = await Promise.all([api.get("/v1/config", configResponse), api.get("/v1/distributors", distributorsResponse)]);
  mustEqual("the factory that everybody is told about", config.factory, factory.address);
  mustEqual("whether the contracts are ready", config.contractsReady, false);
  if (!hasOlderContracts(run)) mustEqual("how many distributors there are", items.length, 0);
  for (const { host, client } of rpcs) {
    const [code, sent] = await Promise.all([client.getCode({ address: factory.address }), client.getTransactionCount({ address: treasury })]);
    mustEqual(`the code of the factory at ${host}`, code, undefined);
    mustEqual(`the number of transactions of the Treasury at ${host}`, sent, 0);
  }
  evidence({ factory: factory.address, treasury });
}

async function followChain({ run: { env, signal }, rpcs }: Early, { evidence }: Notes): Promise<void> {
  must(env.RPC_URLS_A.length > 0 && env.RPC_URLS_B.length > 0, "RPC_URLS_A and RPC_URLS_B both need an RPC");
  const blocks = await Promise.all(rpcs.map(async ({ host, client }) => {
    mustEqual(`the chain of ${host}`, await client.getChainId(), env.CHAIN_ID);
    const first = await client.getBlockNumber();
    const deadline = Date.now() + NEW_BLOCK_WITHIN_MS;
    for (;;) {
      await pause(LOOK_EVERY_MS, signal);
      signal.throwIfAborted();
      const latest = await client.getBlockNumber();
      if (latest > first) return { host, first, latest };
      must(Date.now() < deadline, `${host} has no block after ${first}`);
    }
  }));
  evidence({ chainId: env.CHAIN_ID, blocks });
}

const siteOf = ({ env, signal }: EarlyRun) => ({ url: env.WEB_URL, secret: env.SITE_PREVIEW_SECRET, signal });

async function openPages({ run }: Early, { evidence }: Notes): Promise<void> {
  const { pages } = await withBrowser(siteOf(run), (context) => crawl(context, run.env.WEB_URL, [...PAGES, "/launch"], run.signal));
  mustEqual("the pages with a problem", findBroken(pages), []);
  evidence({ pages: pages.map(({ path }) => path) });
}

/** Everything that somebody enters now is still good for the day when the contracts are there. */
async function fillInForm({ run, treasury }: Early, { evidence }: Notes): Promise<void> {
  const { publisher, attester } = operatorsOf(run.env);
  await withBrowser(siteOf(run), async (context) => {
    const page = await context.newPage();
    await page.goto("/create", { timeout: PAGE_WITHIN_MS });
    const goOn = () => page.getByRole("button", { name: /^(?:Continue|Next)\b/ }).click();
    const isAt = (heading: string) => page.getByText(heading).first().waitFor();

    await isAt("Which asset will recipients get?");
    await page.getByRole("radio", { name: /^ETH\b/ }).check();
    await goOn();
    await isAt("Who gets paid?");
    await page.getByRole("radio", { name: /^Fixed list\b/ }).check();
    await page.locator("textarea").first().fill(`${publisher}, 60\n${attester}, 40`);
    await goOn();
    await isAt("First epoch closes");
    await goOn();
    await isAt("Route revenue through a splitter?");
    await goOn();

    const owner = page.getByLabel(/owner/i).first();
    if (await owner.isEditable().catch(() => false)) await owner.fill(treasury);
    for (const promise of [/payout asset can't be withdrawn/, /lawful where I operate/]) await page.getByRole("checkbox", { name: promise }).check();
    const button = page.getByRole("button", { name: "Create distributor" });
    await page.getByText(NOT_YET).first().waitFor();
    must(await button.isDisabled(), "the last button can be pressed although there are no contracts");
    evidence({ lastButton: NOT_YET });
  });
}

/** The address is derived once more from the key itself, because nobody gets back what is sent to a wrong one. */
async function askOwner({ run, api, treasury }: Early, { evidence }: Notes): Promise<void> {
  const { testnet: { address, requiredWei, costs, balanceWei, state, chainId } } = await api.get("/v1/launch", launchResponse);
  mustEqual("the address that the owner is asked to pay", address, treasury);
  mustEqual("the chain and the state of the launch", [chainId, state], [run.env.CHAIN_ID, "waiting_for_funds"]);
  must(BigInt(requiredWei) > 0n, "the owner is asked for nothing");
  const parts = Object.values(costs).map(BigInt);
  mustEqual("what the parts of the amount add up to", String(parts.reduce((sum, part) => sum + part, 0n)), requiredWei);
  const amount = formatAmount(BigInt(requiredWei), 18);
  await withBrowser(siteOf(run), async (context) => {
    const page = await context.newPage();
    await page.goto("/launch", { timeout: PAGE_WITHIN_MS });
    await page.getByText(`Send ${amount} testnet ETH to deploy the contracts.`).first().waitFor();
    const text = await page.innerText("main");
    must(text.includes(getAddress(treasury)), "the page doesn't show the whole address with its checksum");
    for (const part of parts) must(text.includes(`${formatAmount(part, 18)} testnet ETH`), `the page doesn't say what ${part} wei of the amount are for`);
  });
  evidence({ address, amount: `${amount} testnet ETH`, balanceWei });
}

/** A closed site says that it opens soon, and never that there is something to pay. One that has opened for older contracts stays open. */
async function keepClosed({ run, api }: Early, { evidence }: Notes): Promise<void> {
  const { env, signal } = run;
  const { siteOpen } = await api.get("/v1/config", configResponse);
  if (!hasOlderContracts(run)) mustEqual("whether the site is open", siteOpen, false);
  await withBrowser(siteOf(run), async (context) => {
    const page = await context.newPage();
    mustEqual("the answer of /launch", (await page.goto("/launch", { timeout: PAGE_WITHIN_MS }))?.status(), 404);
  });
  evidence({ siteOpen, launch: 404 });
  if (siteOpen) return;
  const home = await fetch(env.WEB_URL, { signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_WITHIN_MS)]) });
  const text = await home.text();
  for (const sentence of ["Azara opens soon.", "Revenue payouts anyone can recompute, on Robinhood Chain."]) must(text.includes(sentence), `the opening page doesn't say "${sentence}"`);
  // The first page that the public ever sees. The web suite only knows the open site.
  const found = await withBrowser({ ...siteOf(run), secret: null }, async (context) => {
    const page = await context.newPage();
    await page.goto("/", { timeout: PAGE_WITHIN_MS });
    await page.getByRole("heading", { level: 1, name: "Azara opens soon." }).waitFor();
    return await lookAround(page, "opening");
  });
  mustEqual("what is wrong with the opening page", found, { overflow: [], violations: [] });
  evidence({ home: home.status });
}

async function copyDatabase({ run: { env, database: { db }, signal } }: Early, { evidence }: Notes): Promise<void> {
  must(await backup([], signal), "the copy could not be made or not be read");
  evidence(present(await lastRun(db, "backup", env.APP_COMMIT), "nothing is known about the copy").summary);
}

const SCENARIOS: readonly Scenario<Early>[] = [
  { id: "PRE1", title: "Find every service ready, and waiting for the contracts", environments: EVERYWHERE, run: findServices },
  { id: "PRE2", title: "Announce the factory while there is nothing at its address", environments: EVERYWHERE, run: announceFactory },
  { id: "PRE3", title: "Follow the right chain through every RPC", environments: EVERYWHERE, run: followChain },
  { id: "PRE4", title: "Open every page without any contract", environments: TEST_NETWORKS, run: openPages },
  { id: "PRE5", title: "Fill in a distributor up to the last button", environments: TEST_NETWORKS, run: fillInForm },
  { id: "PRE6", title: "Tell the owner where to send how much", environments: TEST_NETWORKS, run: askOwner },
  { id: "PRE7", title: "Keep production closed", environments: ["production"], run: keepClosed },
  { id: "PRE8", title: "Copy the database, and read the copy to its end", environments: EVERYWHERE, run: copyDatabase },
];

export const preContractSuite = {
  variables: opsVariables,
  run: (run: EarlyRun): Promise<Outcome> => {
    const { env, signal } = run;
    const open = (url: string) => ({
      host: new URL(url).host, client: createReader({ chainId: env.CHAIN_ID, urls: [url], requestsPerSecond: env.RPC_REQUESTS_PER_SECOND }),
    });
    const world: Early = {
      run, treasury: lowercase(env.DEPLOYER_PRIVATE_KEY.address), rpcs: [...env.RPC_URLS_A, ...env.RPC_URLS_B].map(open),
      api: createApi({ url: env.PUBLIC_API_URL, pollMs: LOOK_EVERY_MS, signal }),
    };
    return runScenarios(SCENARIOS, { world, ...stageOf(run) });
  },
} as const;
