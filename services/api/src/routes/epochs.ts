// Epochs of a distributor, and what they pay out.
import { claims, distributors, epochs, factories, ledgers, payouts, profiles, reviews } from "@azara/db/schema";
import { AzaraError } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { epochResponse, epochsResponse, payoutsResponse, proofResponse } from "@azara/protocol/api";
import type { EpochResponse, EpochsResponse, PayoutsResponse, ProofResponse } from "@azara/protocol/api";
import { createRoute } from "@hono/zod-openapi";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { readAssets, recipientsOf, tokensIn } from "../assets.ts";
import { CACHE } from "../caching.ts";
import type { ApiContext, App } from "../context.ts";
import { readDistributor } from "../directory.ts";
import { enginesOf, readEngine } from "../engine.ts";
import { describeEpoch, epochBefore } from "../epoch-state.ts";
import { addressParam, answers, distributorParams, epochParams } from "../openapi.ts";
import { asOf, behind, createPager, keyPart, pageQuery, readHead } from "../page.ts";
import { readPolicies } from "../policies.ts";
import { readProofs } from "../proofs.ts";

const listRoute = createRoute({
  method: "get", path: "/v1/distributors/{address}/epochs", tags: ["Epochs"], summary: "The history of a distributor",
  description: "The newest epoch first.",
  request: { params: distributorParams, query: z.object(pageQuery) },
  responses: answers("One page.", epochsResponse, ["BAD_REQUEST", "DISTRIBUTOR_NOT_FOUND"]),
});

const detailRoute = createRoute({
  method: "get", path: "/v1/distributors/{address}/epochs/{id}", tags: ["Epochs"], summary: "One epoch",
  description: "Its hashes, amounts and transactions, and what the attester checked.",
  request: { params: epochParams },
  responses: answers("The epoch.", epochResponse, ["BAD_REQUEST", "DISTRIBUTOR_NOT_FOUND", "EPOCH_NOT_FOUND"]),
});

const payoutsRoute = createRoute({
  method: "get", path: "/v1/distributors/{address}/epochs/{id}/payouts", tags: ["Epochs"], summary: "What an epoch pays to whom",
  description: "The largest payout first. The list is empty when Azara didn't compute the epoch.",
  request: {
    params: epochParams,
    query: z.object({ ...pageQuery, account: addressParam.optional().meta({ description: "Only the payout of this address." }) }),
  },
  responses: answers("One page.", payoutsResponse, ["BAD_REQUEST", "DISTRIBUTOR_NOT_FOUND", "EPOCH_NOT_FOUND"]),
});

const proofRoute = createRoute({
  method: "get", path: "/v1/distributors/{address}/epochs/{id}/proof/{account}", tags: ["Epochs"], summary: "The proof for one payout",
  description: "Pass `account`, `amount` and `proof` to `claim` of the distributor. Any wallet can send that transaction. The funds go to `account`.",
  request: { params: epochParams.extend({ account: addressParam.meta({ description: "The recipient." }) }) },
  responses: answers("The proof.", proofResponse, ["BAD_REQUEST", "DISTRIBUTOR_NOT_FOUND", "EPOCH_NOT_FOUND", "PAYOUT_NOT_FOUND", "LEDGER_NOT_FOUND"]),
});

const latestFirst = createPager(z.tuple([keyPart.int32]));
const largestFirst = createPager(z.tuple([keyPart.uint256, keyPart.address]));

export function addEpochs(app: App, context: ApiContext): void {
  const { db } = context;

  app.openapi(listRoute, async (c) => {
    const { address } = c.req.valid("param");
    const { limit, cursor } = c.req.valid("query");
    const head = await readHead(db);
    const { staleAfter } = await readDistributor(db, address);
    const before = epochBefore(db);
    const rows = await db
      .select({ epoch: epochs, before: { id: before.id, policyHash: before.policyHash } })
      .from(epochs)
      .leftJoinLateral(before, sql`true`)
      .where(and(eq(epochs.distributor, address), behind([epochs.id], latestFirst.after(cursor))))
      .orderBy(desc(epochs.id))
      .limit(limit + 1);
    const page = latestFirst.cut(rows, limit, ({ epoch }) => [epoch.id]);
    const policyOf = await readPolicies(db, page.rows.map(({ epoch }) => epoch.policyHash));
    const body: EpochsResponse = {
      items: page.rows.map((found) => describeEpoch(found, policyOf(found.epoch.policyHash), staleAfter, head.latestTime)),
      nextCursor: page.nextCursor,
      ...asOf(head),
    };
    return c.json(body, 200, { "Cache-Control": CACHE.list });
  });

  app.openapi(detailRoute, async (c) => {
    const { address, id } = c.req.valid("param");
    const head = await readHead(db);
    const { row, epoch, before, name, ledgerBytes, review } = await readEpoch(address, id);
    const policy = (await readPolicies(db, [epoch.policyHash]))(epoch.policyHash);
    const [assetOf, { engine }, ours] = await Promise.all([
      readAssets(context, [row.asset, ...tokensIn([policy])]), readEngine(db),
      db.select({ publisher: factories.publisher, attester: factories.attester }).from(factories),
    ]);

    const body: EpochResponse = {
      distributor: address,
      distributorName: name,
      asset: assetOf(row.asset),
      ...describeEpoch({ epoch, before }, policy, row.staleAfter, head.latestTime),
      root: epoch.root,
      dataHash: epoch.dataHash,
      policyHash: epoch.policyHash,
      policy,
      payees: recipientsOf(policy, assetOf),
      dust: String(epoch.pool - epoch.total),
      startBlock: String(epoch.startBlock),
      endBlock: String(epoch.endBlock),
      dataUri: epoch.dataUri,
      ledgerBytes,
      tx: { propose: epoch.proposeTx, attest: epoch.attestTx, cancel: epoch.cancelTx, close: epoch.closeTx },
      cancelledBy: epoch.cancelledAs,
      cancelledAt: epoch.cancelledAt === null ? null : Number(epoch.cancelledAt),
      review: review === null
        ? null
        : { verdict: review.verdict, checks: review.checks, checkedAt: Math.floor(review.checkedAt.getTime() / 1_000) },
      engines: enginesOf({
        isOurPublisher: ours.some(({ publisher }) => publisher === epoch.publisher),
        waitsForUs: epoch.status === "proposed" && ours.some(({ attester }) => attester === row.attester),
        checkedBy: review?.engineSha256 ?? null,
      }, engine),
      ...asOf(head),
    };
    return c.json(body, 200, { "Cache-Control": CACHE.live });
  });

  app.openapi(payoutsRoute, async (c) => {
    const { address, id } = c.req.valid("param");
    const { limit, cursor, account } = c.req.valid("query");
    const head = await readHead(db);
    const { epoch } = await readEpoch(address, id);
    const shown = db
      .select({ account: payouts.account, weight: payouts.weight, amount: payouts.amount, treeIndex: payouts.treeIndex })
      .from(payouts)
      .where(and(
        // The publisher stores payouts before it proposes them. They count once the chain names the same ledger.
        eq(payouts.distributor, address), eq(payouts.epochId, id), eq(payouts.dataHash, epoch.dataHash),
        account === undefined ? undefined : eq(payouts.account, account),
        behind([payouts.amount, payouts.account], largestFirst.after(cursor)),
      ))
      .orderBy(desc(payouts.amount), desc(payouts.account))
      .limit(limit + 1)
      .as("shown");
    // Looked up one by one. Soon after an epoch was stored, Postgres doesn't know yet how large it
    // is, and would read all claims for every row.
    const claim = db
      .select({ txHash: claims.txHash, sentTo: claims.sentTo, blockTime: claims.blockTime })
      .from(claims)
      .where(and(eq(claims.distributor, address), eq(claims.epochId, id), eq(claims.account, shown.account)))
      .limit(1)
      .as("claim");
    const rows = await db
      .select({
        account: shown.account, weight: shown.weight, amount: shown.amount, treeIndex: shown.treeIndex,
        claim: { txHash: claim.txHash, sentTo: claim.sentTo, blockTime: claim.blockTime },
      })
      .from(shown)
      .leftJoinLateral(claim, sql`true`)
      .orderBy(desc(shown.amount), desc(shown.account));
    const page = largestFirst.cut(rows, limit, ({ amount, account: last }) => [amount, last]);
    const body: PayoutsResponse = {
      items: page.rows.map(({ claim: paid, ...payout }) => ({
        ...payout,
        weight: String(payout.weight),
        amount: String(payout.amount),
        claim: paid === null ? null : { txHash: paid.txHash, sentTo: paid.sentTo, at: Number(paid.blockTime) },
      })),
      nextCursor: page.nextCursor,
      ...asOf(head),
    };
    return c.json(body, 200, { "Cache-Control": CACHE.list });
  });

  app.openapi(proofRoute, async (c) => {
    const { address, id, account } = c.req.valid("param");
    const { epoch, ledgerBytes } = await readEpoch(address, id);
    const [payout] = await db
      .select({ dataHash: payouts.dataHash, treeIndex: payouts.treeIndex, amount: payouts.amount })
      .from(payouts)
      .where(and(eq(payouts.distributor, address), eq(payouts.epochId, id), eq(payouts.account, account), eq(payouts.dataHash, epoch.dataHash)));
    if (payout === undefined) throw new AzaraError(ledgerBytes === null ? "LEDGER_NOT_FOUND" : "PAYOUT_NOT_FOUND");
    const [proof] = await readProofs(db, [payout]);
    if (proof === undefined || proof === null) throw new AzaraError("LEDGER_NOT_FOUND");
    const body: ProofResponse = { account, amount: String(payout.amount), proof };
    return c.json(body, 200, { "Cache-Control": CACHE.live });
  });

  /** Throws DISTRIBUTOR_NOT_FOUND or EPOCH_NOT_FOUND. */
  async function readEpoch(distributor: Address, id: number) {
    const before = epochBefore(db);
    const [found] = await db
      .select({
        row: distributors, epoch: epochs, before: { id: before.id, policyHash: before.policyHash },
        name: profiles.name, ledgerBytes: ledgers.rawBytes, review: reviews,
      })
      .from(distributors)
      .leftJoin(epochs, and(eq(epochs.distributor, distributors.address), eq(epochs.id, id)))
      .leftJoinLateral(before, sql`true`)
      .leftJoin(profiles, eq(profiles.distributor, distributors.address))
      .leftJoin(ledgers, eq(ledgers.dataHash, epochs.dataHash))
      .leftJoin(reviews, and(eq(reviews.distributor, epochs.distributor), eq(reviews.epochId, epochs.id), eq(reviews.dataHash, epochs.dataHash)))
      .where(eq(distributors.address, distributor));
    if (found === undefined) throw new AzaraError("DISTRIBUTOR_NOT_FOUND");
    const { epoch, ...rest } = found;
    if (epoch === null) throw new AzaraError("EPOCH_NOT_FOUND");
    return { epoch, ...rest };
  }
}
