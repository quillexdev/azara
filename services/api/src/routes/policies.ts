// The rules that distributors are bound to. A contract stores only their hash, so somebody has to
// keep the text.
import { distributors, epochs, policies, tokens } from "@azara/db/schema";
import { AzaraError, canonicalizePolicy, formatAmount, hashPolicy, largestPayout, lowestMinAmount } from "@azara/protocol";
import type { HoldersPolicy, Policy } from "@azara/protocol";
import { policyCreatedResponse } from "@azara/protocol/api";
import { createRoute } from "@hono/zod-openapi";
import { eq, sql } from "drizzle-orm";
import { CACHE } from "../caching.ts";
import type { ApiContext, App } from "../context.ts";
import { listProblems, TokenNotEligible } from "../errors.ts";
import { bodyAnswers, hashParams, policySchema, rawAnswers } from "../openapi.ts";
import type { Preflight } from "../preflight.ts";

/**
 * Anybody can send rules, and the indexer deletes unused ones only after a week. Until then no
 * more than these are kept, or they could fill the disk.
 */
const MOST_UNUSED = 2_000;

const readRoute = createRoute({
  method: "get", path: "/v1/policies/{hash}", tags: ["Files"], summary: "The rules behind a hash",
  description: "The canonical JSON of the rules, as RFC 8785 describes it. The keccak256 hash of the answer is the hash in the path.",
  request: { params: hashParams("hash", "`policyHash` of a distributor or an epoch.") },
  responses: rawAnswers("The rules.", { "application/json": { schema: policySchema } }, ["BAD_REQUEST", "NOT_FOUND"]),
});

const writeRoute = createRoute({
  method: "post", path: "/v1/policies", tags: ["Files"], summary: "Hand in the rules behind a hash",
  description:
    "Do this before the transaction that creates a distributor or changes its rules. Sending the same rules again changes nothing. " +
    "Rules that no distributor uses are deleted after 7 days. " +
    "When holders share the pool, `minAmount` has to be at least `maxPool` of the asset divided by 2,000,000, rounded up. " +
    "It can never be more than what one account can get from the largest pool.",
  request: { body: { required: true, content: { "application/json": { schema: policySchema } } } },
  responses: bodyAnswers("Azara has the rules.", policyCreatedResponse, ["POLICY_INVALID", "TOKEN_NOT_ELIGIBLE"]),
});

export function addPolicies(app: App, { config, db }: ApiContext, preflight: Preflight): void {
  app.openapi(readRoute, async (c) => {
    const { hash } = c.req.valid("param");
    const [policy] = await db.select({ canonical: policies.canonical }).from(policies).where(eq(policies.hash, hash));
    if (policy === undefined) throw new AzaraError("NOT_FOUND", "Azara has no rules with this hash.");
    return c.body(policy.canonical, 200, { "Cache-Control": CACHE.forever, "Content-Type": "application/json" });
  });

  app.openapi(writeRoute, async (c) => {
    const policy = c.req.valid("json");
    checkSupport(policy);
    if (policy.mode === "holders-twab") await checkToken(policy, c.get("visitor"));
    const policyHash = hashPolicy(policy);
    const [stored] = await db
      .insert(policies)
      .values({ hash: policyHash, body: policy, canonical: canonicalizePolicy(policy) })
      // Whoever sends them again is about to use them, so they get the full week again.
      .onConflictDoUpdate({ target: policies.hash, set: { createdAt: sql`now()` } })
      .returning({ isNew: sql<boolean>`xmax = 0` });
    if (stored?.isNew === true) await forgetOldest();
    return c.json({ policyHash }, 200, { "Cache-Control": CACHE.never });
  }, (result) => {
    if (!result.success) throw new AzaraError("POLICY_INVALID", listProblems(result.error));
  });

  /** Refuses rules that would never pay anything out here. */
  function checkSupport(policy: Policy): void {
    const { chainId, asset, mode, periodSeconds, minPool, minAmount } = policy;
    const supported = config.assets.find(({ address }) => address === asset);
    if (chainId !== String(config.chainId)) throw new AzaraError("POLICY_INVALID", `chainId: this is chain ${config.chainId}`);
    if (supported === undefined) throw new AzaraError("POLICY_INVALID", "asset: Azara doesn't pay out this token");
    if (!config.allowedPeriods.includes(BigInt(periodSeconds))) {
      throw new AzaraError("POLICY_INVALID", `periodSeconds: must be one of ${config.allowedPeriods.join(", ")}`);
    }
    const inWords = (amount: bigint) => `${formatAmount(amount, supported.decimals)} ${supported.symbol}`;
    if (BigInt(minPool) > supported.maxPool) {
      throw new AzaraError("POLICY_INVALID", `minPool: one epoch pays out at most ${inWords(supported.maxPool)}`);
    }
    const largest = largestPayout(policy, supported.maxPool);
    if (BigInt(minAmount) > largest) {
      throw new AzaraError("POLICY_INVALID", `minAmount: nobody can get more than ${inWords(largest)} from one epoch`);
    }
    const lowest = lowestMinAmount(supported.maxPool);
    if (mode === "holders-twab" && BigInt(minAmount) < lowest) {
      throw new AzaraError("POLICY_INVALID", `minAmount: must be at least ${inWords(lowest)} when holders share the pool`);
    }
  }

  async function checkToken({ token, periodSeconds }: HoldersPolicy, visitor: string): Promise<void> {
    const { token: info, reasons: [reason], projections } = await preflight(token, visitor);
    if (reason !== undefined || info === null) throw new TokenNotEligible(reason ?? "NOT_ERC20");
    const isQuiet = projections.some((projection) => projection.periodSeconds === Number(periodSeconds) && projection.fits);
    if (!isQuiet) throw new TokenNotEligible("CAPACITY");
    await db.insert(tokens).values(info).onConflictDoNothing();
  }

  async function forgetOldest(): Promise<void> {
    await db.delete(policies).where(sql`${policies.hash} in (
      select ${policies.hash} from ${policies}
      where ${policies.hash} not in (select ${distributors.policyHash} from ${distributors})
        and ${policies.hash} not in (
          select ${distributors.pendingPolicy} ->> 'policyHash' from ${distributors} where ${distributors.pendingPolicy} is not null
        )
        and ${policies.hash} not in (select ${epochs.policyHash} from ${epochs})
      order by ${policies.createdAt} desc offset ${MOST_UNUSED})`);
  }
}
