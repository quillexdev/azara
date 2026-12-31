// Everything about one distributor.
import { maxPoolOf } from "@azara/chain/config";
import { isLastBeforeNewRules } from "@azara/chain/distributor";
import { tokenStream } from "@azara/db";
import { chainCursors, chainHead, distributors, epochJobs, epochs, factories, profiles, sourceChecks, splitters, tokens } from "@azara/db/schema";
import { AzaraError, nextPeriod } from "@azara/protocol";
import type { Address, Policy } from "@azara/protocol";
import { distributorResponse } from "@azara/protocol/api";
import type { DistributorResponse } from "@azara/protocol/api";
import { HOLD_CODES } from "@azara/protocol/errors";
import type { HoldCode } from "@azara/protocol/errors";
import { createRoute } from "@hono/zod-openapi";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { readAssets, recipientsOf, tokensIn } from "../assets.ts";
import { CACHE } from "../caching.ts";
import type { ApiContext, App } from "../context.ts";
import { waitsForIssuer } from "../epoch-state.ts";
import { fromChain } from "../flow.ts";
import { answers, distributorParams } from "../openapi.ts";
import { asOf, NO_HEAD } from "../page.ts";
import type { Head } from "../page.ts";
import { nextPolicyHash, readPolicies, rulesOf } from "../policies.ts";
import type { DistributorRow } from "../policies.ts";
import { createTotals } from "../totals.ts";

/** The indexer reads on every few seconds, so it is always a few blocks behind. That is not worth a progress bar. */
const ALMOST_THERE_BLOCKS = 5_000n;
/** Anybody can create splitters for any distributor. The one of the issuer comes first, and then those that received the most. */
const MOST_SPLITTERS = 20;

const route = createRoute({
  method: "get", path: "/v1/distributors/{address}", tags: ["Distributors"], summary: "One distributor",
  description: "Its rules, operators, funds, the next epoch, and what holds that up.",
  request: { params: distributorParams },
  responses: answers("The distributor.", distributorResponse, ["BAD_REQUEST", "DISTRIBUTOR_NOT_FOUND"]),
});

export function addDistributor(app: App, context: ApiContext): void {
  const { config, db } = context;
  const totalsOf = createTotals(context);

  app.openapi(route, async (c) => {
    const { address } = c.req.valid("param");
    // What was claimed belongs to the block that the head names, so both come out of the same query.
    const claimedSoFar = sql<string>`(select coalesce(sum(${epochs.claimed}), 0) from ${epochs} where ${epochs.distributor} = ${distributors.address})`;
    const [found] = await db
      .select({
        row: distributors, factory: factories, profile: profiles, job: epochJobs, source: sourceChecks.state, seen: chainHead,
        claimed: claimedSoFar.mapWith(BigInt), isStopped: sql<boolean | null>`${waitsForIssuer(db)}`,
      })
      .from(distributors)
      .leftJoin(chainHead, sql`true`)
      .innerJoin(factories, eq(factories.address, distributors.factory))
      .leftJoin(profiles, eq(profiles.distributor, distributors.address))
      .leftJoin(epochJobs, and(eq(epochJobs.distributor, distributors.address), eq(epochJobs.periodStart, distributors.nextPeriodStart)))
      .leftJoin(sourceChecks, eq(sourceChecks.address, distributors.address))
      .where(eq(distributors.address, address));
    if (found === undefined) throw new AzaraError("DISTRIBUTOR_NOT_FOUND");
    const { row, factory, profile, source, claimed } = found;
    const head = found.seen ?? NO_HEAD;
    const { policyHash, pendingPolicy, pendingRoles } = row;
    // A distributor stays with its operators when Azara deploys a factory with new ones.
    const all = await db.select({ address: factories.address, publisher: factories.publisher, attester: factories.attester }).from(factories);
    const today = all.find(({ address: other }) => other === config.factory) ?? factory;
    const isRetired = (role: "publisher" | "attester") => row[role] !== today[role] && all.some((other) => other[role] === row[role]);
    const isServed = row.publisher === today.publisher;
    // The publisher only goes on with a job while it is the one that the distributor names.
    const job = isServed ? found.job : null;

    const [totals, own, policyOf] = await Promise.all([
      fromChain(totalsOf(address, row.asset, head.latestBlock)),
      db
        .select()
        .from(splitters)
        .where(eq(splitters.distributor, address))
        .orderBy(desc(sql`${splitters.createdTx} = ${row.createdTx}`), desc(splitters.totalReceived), asc(splitters.address))
        .limit(MOST_SPLITTERS),
      readPolicies(db, [policyHash, ...(pendingPolicy === null ? [] : [pendingPolicy.policyHash])]),
    ]);
    const policy = policyOf(policyHash);
    const pending = pendingPolicy === null ? null : policyOf(pendingPolicy.policyHash);
    const next = policyOf(nextPolicyHash(row));
    const [assetOf, indexing] = await Promise.all([
      readAssets(context, [row.asset, ...tokensIn([policy, pending])]),
      isServed && next?.mode === "holders-twab" ? readProgress(context, next.token, head) : null,
    ]);
    const maxPool = maxPoolOf(config, row.asset);

    const body: DistributorResponse = {
      address,
      factory: row.factory,
      owner: row.owner,
      pendingOwner: row.pendingOwner,
      asset: assetOf(row.asset),
      profile: profile === null
        ? null
        : { name: profile.name, description: profile.description, website: profile.website, updatedAt: Math.floor(profile.updatedAt.getTime() / 1_000) },
      profileNonce: String((profile?.nonce ?? 0n) + 1n),
      operators: {
        publisher: row.publisher,
        attester: row.attester,
        azara: isServed && row.attester === today.attester,
        retired: isRetired("publisher") || isRetired("attester"),
      },
      reviewPeriod: Number(row.reviewPeriod),
      claimWindow: Number(row.claimWindow),
      roleDelay: Number(row.roleDelay),
      staleAfter: Number(row.staleAfter),
      startAt: Number(row.startAt),
      policyHash,
      policy,
      recipients: recipientsOf(policy, assetOf),
      pendingPolicy: pendingPolicy === null
        ? null
        : { policyHash: pendingPolicy.policyHash, effectiveAt: Number(pendingPolicy.effectiveAt), policy: pending, recipients: recipientsOf(pending, assetOf) },
      pendingOperators: pendingRoles === null ? null : { ...pendingRoles, effectiveAt: Number(pendingRoles.effectiveAt) },
      totals: {
        received: String(totals.available + totals.reserved + claimed),
        claimed: String(claimed),
        waiting: String(totals.reserved),
        available: String(totals.available),
      },
      nextEpoch: next === null ? null : describeNext({ row, policy: next, head, pool: totals.available < maxPool ? totals.available : maxPool, job }),
      hold: job === null ? null : describeHold(job, found.isStopped === true),
      indexing,
      splitters: own.map(({ distributor: _, totalReceived, totalShared, ...splitter }) => ({
        ...splitter, totalReceived: String(totalReceived), totalShared: String(totalShared),
      })),
      epochCount: row.epochCount,
      maxPool: String(maxPool),
      sourceVerified: source === "verified",
      createdAt: Number(row.createdTime),
      createdTx: row.createdTx,
      ...asOf(head),
    };
    return c.json(body, 200, { "Cache-Control": CACHE.live });
  });
}

type Job = typeof epochJobs.$inferSelect;
type Next = { row: DistributorRow; policy: Policy; head: Head; pool: bigint; job: Job | null };

/** The period that has ended and waits for its epoch, or else the one that is running. */
function describeNext({ row, policy, head: { safeTime }, pool, job }: Next): DistributorResponse["nextEpoch"] {
  const { nextPeriodStart } = row;
  const period = BigInt(policy.periodSeconds);
  const { start, end, covered } =
    nextPeriod({ nextStart: nextPeriodStart, safeTime, period }) ?? { start: nextPeriodStart, end: nextPeriodStart + period, covered: 1 };
  return {
    periodStart: Number(start),
    periodEnd: Number(end),
    periodsCovered: covered,
    pool: String(pool),
    minPool: policy.minPool,
    belowMinimum: pool < BigInt(policy.minPool) && !isLastBeforeNewRules(rulesOf(row), { start, end }),
    // The publisher looks at it again as soon as one more period is over.
    rolledOver: job?.state !== "rolled_over" || job.periodEnd !== end ? null : job.lastErrorCode === "NO_RECIPIENTS" ? "NO_RECIPIENTS" : "TOO_LITTLE",
  };
}

const NAMES_AN_EPOCH: readonly HoldCode[] = ["CANCELLED_BY_ISSUER", "ATTESTER_REJECTED"];

function describeHold({ state, lastErrorCode, periodStart, epochId }: Job, isStopped: boolean): DistributorResponse["hold"] {
  const code = isStopped ? "CANCELLED_BY_ISSUER" : state === "held" ? HOLD_CODES.find((known) => known === lastErrorCode) : undefined;
  if (code === undefined) return null;
  // Every job remembers the newest epoch. For most reasons that is an older one that went well.
  return { code, periodStart: Number(periodStart), epochId: NAMES_AN_EPOCH.includes(code) ? epochId : null };
}

/** How much of a token's history the indexer has read, or null when it is done or has given up. */
async function readProgress({ db }: ApiContext, token: Address, { safeBlock }: Head): Promise<DistributorResponse["indexing"]> {
  const [[cursor], [known]] = await Promise.all([
    db.select().from(chainCursors).where(eq(chainCursors.stream, tokenStream(token))),
    db.select({ status: tokens.status }).from(tokens).where(eq(tokens.address, token)),
  ]);
  if (known?.status === "over_capacity") return null;
  if (cursor === undefined) return { token, percent: 0 };
  const { startBlock, nextBlock } = cursor;
  if (nextBlock + ALMOST_THERE_BLOCKS > safeBlock) return null;
  return { token, percent: Number(((nextBlock - startBlock) * 100n) / (safeBlock - startBlock)) };
}
