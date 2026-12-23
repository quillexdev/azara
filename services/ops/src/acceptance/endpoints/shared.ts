// What the scenarios of the API look at. On the test networks the suite makes it, and in
// production it takes what is there, because nothing may change there.
import { readSetting } from "@azara/db";
import type { Address, Hex } from "@azara/protocol";
import { distributorsResponse, epochResponse, epochsResponse, payoutsResponse } from "@azara/protocol/api";
import type { EpochState } from "@azara/protocol/api";
import type { z } from "zod";
import { MOST_BYTES } from "../../../../../apps/web/lib/recompute/limits.ts";
import { must, mustEqual, present } from "../check.ts";
import { createDistributor, fixedRules, HOUR, payIn, POOL, publishRules, startSoon, untilOpen } from "../distributors.ts";
import { NOWHERE, once, Skipped } from "../runner.ts";
import type { Scenario } from "../runner.ts";
import type { Wallet } from "../wallets.ts";
import type { Site, World } from "../world.ts";

/** An epoch with payouts, and somebody who gets one of them. */
export type Sample = { distributor: Address; id: number; account: Address; root: Hex; dataHash: Hex; policyHash: Hex };

/** Two distributors of one owner. Only the first one ever pays. */
export type Own = { world: World; owner: Wallet; paying: Address; resting: Address };

export type Settings = {
  /** What staging and production sign their questions with. */
  peerSecret: string;
  webUrl: string;
  commit: string;
  operators: { publisher: Address; attester: Address };
};

export type ApiWorld = Site & Settings & {
  sample: () => Promise<Sample>;
  /** Only on the test networks. */
  own: () => Promise<Own>;
};

export type ApiScenario = Scenario<ApiWorld>;

export const page = (address: Address) => `/v1/distributors/${address}`;

const HAS_OPENED: readonly EpochState[] = ["open", "ended", "closed"];
/** How many of the public ones are asked. A few requests of the minute have to be left for the scenarios. */
const MOST_TO_ASK = 25;

/** `world` is null where nothing may be created. */
export function shareSite(site: Site, settings: Settings, world: World | null): ApiWorld {
  const own = once(async () => {
    if (world === null) throw new Skipped("nothing may be created here");
    return await makeOwn(world);
  });
  const sample = once(async () => (world === null ? await findSample(site) : await readSample(world, await own())));
  return { ...site, ...settings, own, sample };
}

async function makeOwn(world: World): Promise<Own> {
  const { client, recipients } = world;
  const owner = world.nextIssuer();
  const policyHash = await publishRules(world, fixedRules(world, recipients.map(({ address }, i) => ({ account: address, share: BigInt(i + 1) }))));
  const { address: paying } = await createDistributor(world, NOWHERE, { issuer: owner, policyHash, startAt: await startSoon(world) });
  await payIn(NOWHERE, owner, paying, POOL);
  const { timestamp } = await client.getBlock();
  const { address: resting } = await createDistributor(world, NOWHERE, { issuer: owner, policyHash, startAt: timestamp + HOUR });
  return { world, owner, paying, resting };
}

async function readSample(world: World, { paying }: Own): Promise<Sample> {
  await untilOpen(world, paying);
  return await describeEpoch(world, paying, 1);
}

/**
 * An epoch that everybody could claim from. The first one of production belongs to its canary, which
 * is in no public list, although its pages are as public as all others.
 */
export async function findSample(site: Site): Promise<Sample> {
  const { items } = await site.api.get("/v1/distributors?limit=100", distributorsResponse);
  const hidden = (await readSetting(site.database.db, "hidden_distributors"))?.addresses ?? [];
  for (const distributor of [...items.slice(0, MOST_TO_ASK).map(({ address }) => address), ...hidden]) {
    const { items: epochs } = await site.api.get(`${page(distributor)}/epochs?limit=100`, epochsResponse);
    const epoch = epochs.find(({ status }) => HAS_OPENED.includes(status));
    if (epoch === undefined) continue;
    // Azara has no ledger of an epoch that somebody else has computed, and a browser doesn't take every size.
    const { ledgerBytes } = await site.api.get(`${page(distributor)}/epochs/${epoch.id}`, epochResponse);
    if (ledgerBytes !== null && ledgerBytes <= MOST_BYTES) return await describeEpoch(site, distributor, epoch.id);
  }
  throw new Skipped("no epoch here has opened yet");
}

export async function describeEpoch({ api }: Site, distributor: Address, id: number): Promise<Sample> {
  const path = `${page(distributor)}/epochs/${id}`;
  const { root, dataHash, policyHash } = await api.until(path, epochResponse, "everybody can claim from the epoch", (answer) => HAS_OPENED.includes(answer.status) && answer);
  const { items: [largest] } = await api.get(`${path}/payouts?limit=1`, payoutsResponse);
  return { distributor, id, account: present(largest, "the epoch has no payouts").account, root, dataHash, policyHash };
}

export const CACHE = {
  list: "public, max-age=10, stale-while-revalidate=60",
  live: "no-cache",
  forever: "public, max-age=31536000, immutable",
  never: "no-store",
};

/** On every answer, so that no browser runs, frames or guesses anything in it. */
const ALWAYS = {
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'",
};

export function checkHeaders(what: string, { headers }: Response, wanted: Record<string, string>): void {
  const all = { ...ALWAYS, ...wanted };
  mustEqual(`the headers of ${what}`, Object.fromEntries(Object.keys(all).map((name) => [name, headers.get(name)])), all);
  must(/^[0-9a-f-]{36}$/.test(headers.get("x-request-id") ?? ""), `${what} has no X-Request-Id`);
}

/** Reads one endpoint and checks its headers and the exact shape of the answer. */
export async function read<Schema extends z.ZodType>({ api }: Site, path: string, schema: Schema, cache: string): Promise<z.infer<Schema>> {
  const response = await api.request(path);
  const answer = await api.readAnswer(`GET ${path}`, response, schema);
  checkHeaders(`GET ${path}`, response, { "cache-control": cache, "content-type": "application/json" });
  return answer;
}
