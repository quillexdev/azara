// What one address gets, over all distributors. The claim page is built on this.
import { claims, distributors, epochs, payouts, profiles } from "@azara/db/schema";
import { accountPayoutsResponse, payoutStatusSchema } from "@azara/protocol/api";
import type { AccountPayoutsResponse, PayoutStatus } from "@azara/protocol/api";
import { createRoute } from "@hono/zod-openapi";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { readAssets } from "../assets.ts";
import { CACHE } from "../caching.ts";
import type { ApiContext, App } from "../context.ts";
import { addressParams, answers } from "../openapi.ts";
import { asOf, behind, createPager, keyPart, pageQuery, readHead } from "../page.ts";
import { readProofs } from "../proofs.ts";
import type { Leaf } from "../proofs.ts";

const route = createRoute({
  method: "get", path: "/v1/accounts/{address}/payouts", tags: ["Accounts"], summary: "All payouts of an address",
  description: "The newest epoch first. A payout that can be claimed comes with its proof. Without a `status` the list holds all of them.",
  request: {
    params: addressParams("The recipient."),
    query: z.object({ ...pageQuery, status: payoutStatusSchema.optional().meta({ description: "Only payouts in this state." }) }),
  },
  responses: answers("One page.", accountPayoutsResponse, ["BAD_REQUEST"]),
});

const newestFirst = createPager(z.tuple([keyPart.int64, keyPart.address, keyPart.int32]));

export function addAccounts(app: App, context: ApiContext): void {
  const { db } = context;

  app.openapi(route, async (c) => {
    const { address } = c.req.valid("param");
    const { limit, cursor, status } = c.req.valid("query");
    const head = await readHead(db);
    // Stored payouts count once the chain names the same ledger.
    const owed = db
      .select({ distributor: payouts.distributor, epochId: payouts.epochId, amount: payouts.amount, treeIndex: payouts.treeIndex })
      .from(payouts)
      .innerJoin(epochs, and(eq(epochs.distributor, payouts.distributor), eq(epochs.id, payouts.epochId), eq(epochs.dataHash, payouts.dataHash)))
      .where(eq(payouts.account, address))
      .as("owed");
    // An issuer with an own publisher leaves claims on chain that Azara stored no payouts for.
    const paid = db.select().from(claims).where(eq(claims.account, address)).as("paid");
    const now = head.latestTime;
    const state = sql<PayoutStatus | null>`case
      when ${paid.txHash} is not null then 'claimed'
      when ${epochs.status} = 'closed' then 'expired'
      when ${epochs.status} <> 'review' then null
      when ${epochs.claimableAt} > ${now} then 'upcoming'
      when ${epochs.expiresAt} > ${now} then 'claimable'
      else 'expired' end`;

    const rows = await db
      .select({
        epoch: epochs, asset: distributors.asset, name: profiles.name, state,
        payout: { amount: owed.amount, treeIndex: owed.treeIndex },
        claim: { amount: paid.amount, txHash: paid.txHash, sentTo: paid.sentTo, blockTime: paid.blockTime },
      })
      .from(owed)
      .fullJoin(paid, and(eq(paid.distributor, owed.distributor), eq(paid.epochId, owed.epochId)))
      .innerJoin(epochs, and(
        eq(epochs.distributor, sql`coalesce(${owed.distributor}, ${paid.distributor})`),
        eq(epochs.id, sql`coalesce(${owed.epochId}, ${paid.epochId})`),
      ))
      .innerJoin(distributors, eq(distributors.address, epochs.distributor))
      .leftJoin(profiles, eq(profiles.distributor, epochs.distributor))
      .where(and(
        status === undefined ? isNotNull(state) : eq(state, status),
        behind([epochs.proposedBlock, epochs.distributor, epochs.id], newestFirst.after(cursor)),
      ))
      .orderBy(desc(epochs.proposedBlock), desc(epochs.distributor), desc(epochs.id))
      .limit(limit + 1);
    const page = newestFirst.cut(rows, limit, ({ epoch }) => [epoch.proposedBlock, epoch.distributor, epoch.id]);

    const claimable = page.rows.filter((row) => row.state === "claimable");
    const leaves = claimable.map(({ epoch, payout }): Leaf => ({ dataHash: epoch.dataHash, treeIndex: payout?.treeIndex ?? 0 }));
    const proofs = await readProofs(db, leaves);
    const proofOf = new Map(claimable.map(({ epoch }, i) => [epoch, proofs[i] ?? null]));
    const assetOf = await readAssets(context, page.rows.map(({ asset }) => asset));
    const body: AccountPayoutsResponse = {
      items: page.rows.map(({ epoch, asset, name, state: current, payout, claim }) => ({
        distributor: epoch.distributor,
        distributorName: name,
        asset: assetOf(asset),
        epochId: epoch.id,
        status: current ?? "upcoming",
        amount: String(claim?.amount ?? payout?.amount ?? 0n),
        claimableAt: epoch.claimableAt === null ? null : Number(epoch.claimableAt),
        expiresAt: epoch.expiresAt === null ? null : Number(epoch.expiresAt),
        proof: proofOf.get(epoch) ?? null,
        claim: claim === null ? null : { txHash: claim.txHash, sentTo: claim.sentTo, at: Number(claim.blockTime) },
      })),
      nextCursor: page.nextCursor,
      ...asOf(head),
    };
    return c.json(body, 200, { "Cache-Control": CACHE.list });
  });
}
