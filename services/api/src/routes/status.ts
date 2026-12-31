// How the system is doing, for the status page and for monitoring.
import { attesterHeartbeats, distributors, epochJobs, epochs, factories, heartbeats, opsRuns } from "@azara/db/schema";
import type { HeartbeatDetail } from "@azara/db";
import { statusResponse } from "@azara/protocol/api";
import type { StatusResponse } from "@azara/protocol/api";
import { createRoute } from "@hono/zod-openapi";
import { and, count, eq, exists, inArray, lte, or, sql } from "drizzle-orm";
import { CACHE } from "../caching.ts";
import type { ApiContext, App } from "../context.ts";
import { isListed } from "../directory.ts";
import { readEngine } from "../engine.ts";
import { waitsForIssuer } from "../epoch-state.ts";
import { answers } from "../openapi.ts";
import { readHead } from "../page.ts";

type ServiceState = StatusResponse["services"][number]["state"];
/** What the state in a heartbeat means for those who wait for a payout. Without its engine, the attester confirms nothing. */
const SHOWN_AS: Record<HeartbeatDetail["state"], ServiceState> = { awaiting_contracts: "waiting", awaiting_engine: "delayed", working: "ok" };

/** Limits from docs/07 section 3, in seconds. */
const QUIET_DELAYED = 180;
const LAG_DELAYED = 120;
const DOWN = 900;
/** docs/01: an epoch is on time when it opens at most two hours after its review should have begun. */
const ON_TIME_SECONDS = 7_200;

const route = createRoute({
  method: "get", path: "/v1/status", tags: ["Site"], summary: "How the system is doing",
  description: "The state of every service, and what the build proves about the attester's engine.",
  responses: answers("The status.", statusResponse),
});

export function addStatus(app: App, context: ApiContext): void {
  const { config, db } = context;

  app.openapi(route, async (c) => {
    const head = await readHead(db);
    const listed = await isListed(context);
    const [factory] = await db.select({ address: factories.address }).from(factories).where(eq(factories.address, config.factory));
    const [[clock], beats, attesterBeats, [held], [opened], [recomputed], { engine, rpcIndependent }] = await Promise.all([
      db.select({ now: sql<number>`extract(epoch from now())::float8` }).from(sql`(values (1)) as one`),
      readBeats(heartbeats),
      readBeats(attesterHeartbeats),
      db
        .select({ epochs: count() })
        .from(epochJobs)
        .innerJoin(distributors, and(eq(distributors.address, epochJobs.distributor), eq(distributors.nextPeriodStart, epochJobs.periodStart)))
        // One that names another publisher than Azara's of today doesn't wait for Azara. While the newest
        // factory isn't on chain, Azara goes on with the operators of the older ones.
        .innerJoin(factories, and(eq(factories.address, factory?.address ?? distributors.factory), eq(factories.publisher, distributors.publisher)))
        .where(and(listed, or(eq(epochJobs.state, "held"), waitsForIssuer(db)))),
      db
        .select({
          total: count(),
          onTime: sql<number>`count(*) filter (where ${epochs.claimableAt} - ${distributors.reviewPeriod} - ${epochs.periodEnd} <= ${ON_TIME_SECONDS})`.mapWith(Number),
        })
        .from(epochs)
        .innerJoin(distributors, eq(distributors.address, epochs.distributor))
        .where(and(
          listed, inArray(epochs.status, ["review", "closed"]), lte(epochs.claimableAt, head.latestTime),
          // Other operators keep their own time. Azara's own ones can be those of any factory, because an issuer can move on to newer ones.
          exists(db.select().from(factories).where(eq(factories.publisher, epochs.publisher))),
          exists(db.select().from(factories).where(eq(factories.attester, distributors.attester))),
        )),
      db
        .select({ checks: total("checks"), matches: total("matches") })
        .from(opsRuns)
        .where(eq(opsRuns.command, "recompute-audit")),
      readEngine(db),
    ]);

    const now = Math.floor(clock?.now ?? Date.now() / 1_000);
    // Without a first block there is nothing to be late with. The heartbeat says how the indexer is.
    const lag = head.latestTime === 0n ? 0 : Math.max(0, now - Number(head.latestTime));
    const services: StatusResponse["services"] = [
      { name: "api", state: "ok", lastSeen: now, version: context.commit },
      describeService("indexer", beats, lag > DOWN ? "down" : lag > LAG_DELAYED ? "delayed" : "ok"),
      describeService("publisher", beats),
      describeService("attester", attesterBeats),
    ];
    const worst = worstOf(services.map(({ state }) => state));
    const body: StatusResponse = {
      overall: worst === "down" || worst === "delayed" ? worst : "operational",
      contractsReady: factory !== undefined,
      chainId: config.chainId,
      latestBlock: String(head.latestBlock),
      safeBlock: String(head.safeBlock),
      services,
      indexerLagSeconds: lag,
      heldEpochs: held?.epochs ?? 0,
      attesterRpcIndependent: rpcIndependent,
      engine,
      metrics: {
        recomputeMatches: recomputed?.matches ?? 0,
        recomputeChecks: recomputed?.checks ?? 0,
        onTimeEpochs: opened?.onTime ?? 0,
        totalEpochs: opened?.total ?? 0,
      },
    };
    return c.json(body, 200, { "Cache-Control": CACHE.live });
  });

  function readBeats(table: typeof heartbeats | typeof attesterHeartbeats): Promise<Beat[]> {
    return db
      .select({
        service: table.service, version: table.version, detail: table.detail,
        lastSeen: sql<number>`floor(extract(epoch from ${table.at}))::float8`,
        // By the clock of the database, which is the one that wrote it.
        quietFor: sql<number>`extract(epoch from now() - ${table.at})::float8`,
      })
      .from(table);
  }
}

type Beat = { service: string; version: string; detail: HeartbeatDetail; lastSeen: number; quietFor: number };

/** Adds up one number of the summaries of all runs. */
function total(field: "checks" | "matches") {
  return sql<number>`coalesce(sum((${opsRuns.summary} ->> ${field})::numeric), 0)`.mapWith(Number);
}

/** `atBest` holds back the state when something besides the heartbeat shows a problem. */
function describeService(name: "indexer" | "publisher" | "attester", beats: readonly Beat[], atBest: ServiceState = "ok"): StatusResponse["services"][number] {
  const beat = beats.find(({ service }) => service === name);
  if (beat === undefined) return { name, state: "down", lastSeen: 0, version: "" };
  const { quietFor, detail, lastSeen, version } = beat;
  const own = quietFor > DOWN ? "down" : quietFor > QUIET_DELAYED ? "delayed" : SHOWN_AS[detail.state];
  return { name, state: worstOf([own, atBest]), lastSeen, version };
}

function worstOf(states: readonly ServiceState[]): ServiceState {
  return (["down", "delayed", "waiting"] as const).find((state) => states.includes(state)) ?? "ok";
}
