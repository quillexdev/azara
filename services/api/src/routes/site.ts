// What a client needs before anything else, and the numbers on the home page.
import { START_RANGE } from "@azara/chain/transfers";
import { readSetting } from "@azara/db";
import { distributors, epochs, factories, ledgers } from "@azara/db/schema";
import { MAX_EXCLUDED, MAX_SHARES, ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { configResponse, statsResponse } from "@azara/protocol/api";
import type { ConfigResponse, StatsResponse } from "@azara/protocol/api";
import { createRoute } from "@hono/zod-openapi";
import { and, count, desc, eq, gt, inArray, lte, sum } from "drizzle-orm";
import allLimits from "../../../../contracts/limits.json" with { type: "json" };
import packageJson from "../../package.json" with { type: "json" };
import { readAssets } from "../assets.ts";
import { CACHE } from "../caching.ts";
import type { ApiContext, App } from "../context.ts";
import { isListed } from "../directory.ts";
import { createCache, fromChain } from "../flow.ts";
import { answers } from "../openapi.ts";
import { asOf, readHead } from "../page.ts";

const LOOK_AGAIN_MS = 10_000;

const configRoute = createRoute({
  method: "get", path: "/v1/config", tags: ["Site"], summary: "Settings of this environment",
  description: "Assets with a contract of their own are listed once that contract is on chain.",
  responses: answers("The settings.", configResponse),
});

const statsRoute = createRoute({
  method: "get", path: "/v1/stats", tags: ["Site"], summary: "Totals of all public distributors",
  responses: answers("The totals, without any rounding.", statsResponse),
});

/** Only production starts closed. `ops` opens it after it has paid out a first epoch. */
export async function isSiteOpen({ config, db }: ApiContext): Promise<boolean> {
  return (await readSetting(db, "site_open"))?.open ?? config.appEnv !== "production";
}

export function addSite(app: App, context: ApiContext): void {
  const { config, db, client, log } = context;
  const found = createCache<boolean>({ size: 50, keepMs: (isThere) => (isThere ? Number.POSITIVE_INFINITY : LOOK_AGAIN_MS) });
  /** An RPC that fails must not take the whole answer down, so an asset it can't confirm is left out. */
  const isOnChain = async (address: Address) =>
    address === ZERO_ADDRESS ||
    (await found(address, async () => {
      try {
        return (await fromChain(client.getCode({ address }), 3_000)) !== undefined;
      } catch (error) {
        log.warn({ err: error, asset: address }, "could not look for the contract of an asset");
        return false;
      }
    }));

  app.openapi(configRoute, async (c) => {
    const [isThere, [factory], siteOpen, notice] = await Promise.all([
      Promise.all(config.assets.map(({ address }) => isOnChain(address))),
      db.select().from(factories).where(eq(factories.address, config.factory)),
      isSiteOpen(context),
      readSetting(db, "notice"),
    ]);
    const limits = factory?.params ?? allLimits[config.appEnv];
    const body: ConfigResponse = {
      env: config.appEnv,
      chainId: config.chainId,
      factory: config.factory,
      contractsReady: factory !== undefined,
      siteOpen,
      notice,
      explorerUrl: config.explorerUrl,
      operators: factory === undefined ? null : { publisher: factory.publisher, attester: factory.attester },
      assets: config.assets.filter((_, i) => isThere[i]).map(({ maxPool, ...asset }) => ({ ...asset, maxPool: String(maxPool) })),
      periods: config.allowedPeriods.map(Number),
      limits: {
        roleDelay: Number(limits.roleDelay),
        staleAfter: Number(limits.staleAfter),
        minReviewPeriod: Number(limits.minReviewPeriod),
        maxReviewPeriod: Number(limits.maxReviewPeriod),
        minClaimWindow: Number(limits.minClaimWindow),
        maxClaimWindow: Number(limits.maxClaimWindow),
        startRange: Number(START_RANGE),
        maxShares: MAX_SHARES,
        maxExcluded: MAX_EXCLUDED,
        maxTransfers: config.maxTransfers,
        maxRecipients: config.maxRecipients,
      },
      version: packageJson.version,
      commit: context.commit,
    };
    return c.json(body, 200, { "Cache-Control": CACHE.list });
  });

  app.openapi(statsRoute, async (c) => {
    const head = await readHead(db);
    const listed = await isListed(context);
    const isOpened = and(inArray(epochs.status, ["review", "closed"]), lte(epochs.claimableAt, head.latestTime));
    const isOpen = and(eq(epochs.status, "review"), lte(epochs.claimableAt, head.latestTime), gt(epochs.expiresAt, head.latestTime));
    const [[all], byAsset, [latest]] = await Promise.all([
      db.select({ distributors: count() }).from(distributors).where(listed),
      db
        .select({ asset: distributors.asset, epochs: count(), claimed: sum(epochs.claimed) })
        .from(epochs)
        .innerJoin(distributors, eq(distributors.address, epochs.distributor))
        .where(and(listed, isOpened))
        .groupBy(distributors.asset),
      // The page draws it from its ledger, so one that Azara doesn't have is no use.
      db
        .select({ distributor: epochs.distributor, epochId: epochs.id, claimableAt: epochs.claimableAt })
        .from(epochs)
        .innerJoin(distributors, eq(distributors.address, epochs.distributor))
        .innerJoin(ledgers, eq(ledgers.dataHash, epochs.dataHash))
        .where(and(listed, isOpen))
        .orderBy(desc(epochs.claimableAt), desc(epochs.proposedBlock), desc(epochs.distributor))
        .limit(1),
    ]);
    const assetOf = await readAssets(context, []);
    const body: StatsResponse = {
      distributors: all?.distributors ?? 0,
      epochsOpened: byAsset.reduce((total, row) => total + row.epochs, 0),
      claimed: config.assets.flatMap(({ address }) => {
        const row = byAsset.find(({ asset }) => asset === address);
        return row === undefined ? [] : [{ asset: assetOf(address), amount: row.claimed ?? "0" }];
      }),
      latestOpenEpoch: latest === undefined ? null : { ...latest, claimableAt: Number(latest.claimableAt) },
      ...asOf(head),
    };
    return c.json(body, 200, { "Cache-Control": CACHE.list });
  });
}
