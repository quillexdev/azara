// Reads the whole website as a strict editor would. See docs/12 section 6.
import type { AppEnv } from "@azara/chain/config";
import type { Db } from "@azara/db";
import { epochs, payouts, profiles, tokens } from "@azara/db/schema";
import { ZERO_ADDRESS } from "@azara/protocol";
import { configResponse, launchResponse } from "@azara/protocol/api";
import { pause } from "@azara/shared";
import { desc, eq, notLike } from "drizzle-orm";
import type { z } from "zod";
import { withBrowser } from "../../autopilot/browser.ts";
import type { Outcome, Run } from "../../command.ts";
import { peerAccess, siteAccess } from "../../context.ts";
import { planContracts } from "../../contracts/plan.ts";
import { must, mustEqual, present } from "../check.ts";
import { EVERYWHERE, once, runScenarios, stageOf } from "../runner.ts";
import type { Notes, Scenario } from "../runner.ts";
import { crawl, findBroken, PAGES } from "./crawl.ts";
import type { Crawl } from "./crawl.ts";
import { findDoubtful, findForbidden, findOtherLanguages, findSecrets, kindOf, listStrangers, withoutHash, withoutTexts } from "./rules.ts";
import type { Passage, Strangers } from "./rules.ts";

const variables = { ...siteAccess, ...peerAccess };
type ContentRun = Run<z.infer<z.ZodObject<typeof variables>> & { APP_ENV: AppEnv }>;

const ATTEMPTS = 3;
const ANSWER_WITHIN_MS = 20_000;
/** So many links with the same beginning stand for all of them, such as those to transactions. */
const PER_BEGINNING = 3;
/** Some websites turn programs away, which also shows that they are there. */
const TURNS_PROGRAMS_AWAY = [401, 403, 405, 429];

type Reader = {
  run: ContentRun;
  read: () => Promise<Crawl>;
  strangers: () => Promise<Strangers>;
  /** The texts of every page, without what strangers have written. */
  passages: () => Promise<Passage[]>;
};

/** Pages of the newest epoch. Nothing before there is one. */
async function pagesOfNewestEpoch(db: Db): Promise<string[]> {
  const [epoch] = await db.select({ distributor: epochs.distributor, id: epochs.id }).from(epochs).orderBy(desc(epochs.proposedAt)).limit(1);
  if (epoch === undefined) return [];
  const { distributor, id } = epoch;
  const [payout] = await db.select({ account: payouts.account }).from(payouts).where(eq(payouts.distributor, distributor)).limit(1);
  const ofDistributor = [`/d/${distributor}`, `/d/${distributor}/epochs/${id}`, `/manage/${distributor}`];
  return payout === undefined ? ofDistributor : [...ofDistributor, `/claim?address=${payout.account}`];
}

/** Issuers and tokens choose their names, and a publisher that is not Azara's says where its ledger is. */
async function readStrangers(db: Db, apiUrl: string): Promise<Strangers> {
  const [ofDistributors, ofTokens, ofEpochs] = await Promise.all([
    db.select().from(profiles), db.select().from(tokens),
    db.selectDistinct({ dataUri: epochs.dataUri }).from(epochs).where(notLike(epochs.dataUri, `${apiUrl}/%`)),
  ]);
  return listStrangers(
    [...ofDistributors.flatMap(({ name, description }) => [name, description]), ...ofTokens.flatMap(({ name, symbol }) => [name, symbol])],
    [...ofDistributors.flatMap(({ website }) => website ?? []), ...ofEpochs.map(({ dataUri }) => dataUri)],
  );
}

async function openPages({ read }: Reader, { evidence }: Notes): Promise<void> {
  const { pages, scripts } = await read();
  mustEqual("the pages with a problem", findBroken(pages), []);
  evidence({ pages: pages.length, kinds: [...new Set(pages.map(({ path }) => kindOf(path.split("?")[0] ?? "")))], scripts: scripts.size });
}

async function promiseNothing({ passages }: Reader, { evidence }: Notes): Promise<void> {
  const all = await passages();
  mustEqual("the words that must not be there", findForbidden(all), []);
  evidence({ toReview: findDoubtful(all) });
}

async function speakEnglish({ passages }: Reader, { evidence }: Notes): Promise<void> {
  const all = await passages();
  mustEqual("the words in other languages", findOtherLanguages(all), []);
  evidence({ texts: all.length });
}

/** The other network has its own factory and its own test money, and its API says where they are. */
async function keepNetworksApart({ run: { env, signal }, read, strangers }: Reader, { evidence }: Notes): Promise<void> {
  const peer = present(env.PEER_API_URL, "PEER_API_URL is missing");
  const ask = async (path: string): Promise<unknown> =>
    await (await fetch(`${peer}${path}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_WITHIN_MS)]) })).json();
  const { factory, assets } = configResponse.parse(await ask("/v1/config"));
  const { testnet: { address: treasury } } = launchResponse.parse(await ask("/v1/launch"));
  // Not every test asset is one that Azara pays out, but the Treasury has created all of them.
  const created = planContracts("staging", treasury).map(({ address }) => address);
  must(created.includes(factory), `the Treasury ${treasury} doesn't create the factory ${factory}, so its contracts are unknown`);
  const paid = assets.map(({ address }) => address).filter((address) => address !== ZERO_ADDRESS);
  const strange = [...new Set(["testnet", "46630", treasury, ...created, ...paid])];
  const [{ pages, scripts }, { texts: ofStrangers }] = [await read(), await strangers()];
  const files = [...pages.map(({ path, html, texts }) => [path, withoutTexts([html, ...texts].join("\n"), ofStrangers)] as const), ...scripts];
  const found = files.flatMap(([name, text]) => strange.filter((word) => text.toLowerCase().includes(word.toLowerCase())).map((word) => `${word} in ${name}`));
  mustEqual("what belongs to the test network", found, []);
  evidence({ files: files.length, lookedFor: strange });
}

async function keepSecrets({ read }: Reader, { evidence }: Notes): Promise<void> {
  const { pages, scripts } = await read();
  const files = [...pages.map(({ path, html }) => [path, html] as const), ...scripts];
  must(scripts.size > 0, "no page has loaded a script, so this shows nothing");
  mustEqual("the secrets in public files", files.flatMap(([name, text]) => findSecrets(text, process.env).map((what) => `${what} in ${name}`)), []);
  const hosts = files.flatMap(([, text]) => [...text.matchAll(/\bhttps?:\/\/([\w.-]+\.[a-z]{2,})/g)].map((match) => match[1] ?? ""));
  evidence({ files: files.length, hosts: [...new Set(hosts)].sort() });
}

async function followLinks({ run: { env, signal }, read, strangers }: Reader, { evidence }: Notes): Promise<void> {
  const [{ pages }, { links: ofStrangers }] = [await read(), await strangers()];
  const { origin } = new URL(env.WEB_URL);
  const from = new Map<string, string>();
  const beginnings = new Map<string, number>();
  for (const { path, links } of pages) {
    for (const href of links.filter((link) => URL.canParse(link)).map(withoutHash)) {
      const link = new URL(href);
      const beginning = `${link.origin}${kindOf(link.pathname).replace(/0x[0-9a-fA-F]{64}/g, "[hash]")}`;
      const leadsAway = link.origin !== origin && link.protocol.startsWith("http");
      if (!leadsAway || ofStrangers.has(href) || from.has(href) || (beginnings.get(beginning) ?? 0) >= PER_BEGINNING) continue;
      beginnings.set(beginning, (beginnings.get(beginning) ?? 0) + 1);
      from.set(href, path);
    }
  }
  const answers = await Promise.all([...from.keys()].map(async (href) => [href, await askFor(href, signal)] as const));
  const dead = answers.filter(([, status]) => typeof status !== "number" || (status >= 400 && !TURNS_PROGRAMS_AWAY.includes(status)));
  mustEqual("the links to other websites that are dead", dead.map(([href, status]) => `${href} on ${from.get(href) ?? ""}: ${status}`), []);
  evidence({ links: from.size, turnedAway: answers.filter(([, status]) => TURNS_PROGRAMS_AWAY.includes(Number(status))).map(([href]) => href) });
}

/** The status, or why there is none. */
async function askFor(href: string, signal: AbortSignal): Promise<number | string> {
  let problem: number | string = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    signal.throwIfAborted();
    const limit = AbortSignal.any([signal, AbortSignal.timeout(ANSWER_WITHIN_MS)]);
    problem = await fetch(href, { signal: limit, headers: { "user-agent": "Mozilla/5.0" } }).then(
      async (response) => {
        await response.body?.cancel();
        return response.status;
      },
      (error: unknown) => String(error instanceof Error ? (error.cause ?? error) : error),
    );
    if (typeof problem === "number" && problem < 500) return problem;
    await pause(attempt * 1_000, signal);
  }
  return problem;
}

const SCENARIOS: readonly Scenario<Reader>[] = [
  { id: "CONTENT1", title: "Open every page that another page links to", environments: EVERYWHERE, run: openPages },
  { id: "CONTENT2", title: "Promise nothing that nobody can keep, and leave nothing unfinished", environments: EVERYWHERE, run: promiseNothing },
  { id: "CONTENT3", title: "Speak English on every page", environments: EVERYWHERE, run: speakEnglish },
  { id: "CONTENT4", title: "Show nothing of the test network in production", environments: ["production"], run: keepNetworksApart },
  { id: "CONTENT5", title: "Give away no key in any file", environments: EVERYWHERE, run: keepSecrets },
  { id: "CONTENT6", title: "Link to no other website that is gone", environments: EVERYWHERE, run: followLinks },
];

export const contentSuite = {
  variables,
  run: async (run: ContentRun): Promise<Outcome> => {
    const { env, database: { db }, signal } = run;
    const site = { url: env.WEB_URL, secret: env.SITE_PREVIEW_SECRET, signal };
    return await withBrowser(site, async (context) => {
      const read = once(async () => {
        const paths = [...PAGES, ...(env.APP_ENV === "production" ? [] : ["/launch"]), ...(await pagesOfNewestEpoch(db))];
        return await crawl(context, env.WEB_URL, paths, signal);
      });
      const strangers = once(() => readStrangers(db, env.PUBLIC_API_URL));
      const passages = once(async () => {
        const [{ pages }, { texts: ofStrangers }] = [await read(), await strangers()];
        return pages.flatMap(({ path, texts }) => texts.filter((text) => !ofStrangers.has(text)).map((text) => ({ page: path, text })));
      });
      return await runScenarios(SCENARIOS, { world: { run, read, strangers, passages }, ...stageOf(run) });
    });
  },
} as const;
