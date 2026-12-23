// The directory of distributors, and the funds that came into one of them.
import { cleanText } from "@azara/chain/token";
import { distributors, epochs, fundings, policies, profiles, splitters, tokens } from "@azara/db/schema";
import { distributorsResponse, fundingsResponse } from "@azara/protocol/api";
import type { DistributorsResponse, FundingsResponse } from "@azara/protocol/api";
import { createRoute } from "@hono/zod-openapi";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { readAssets, recipientsOf, tokensIn } from "../assets.ts";
import { CACHE } from "../caching.ts";
import type { ApiContext, App } from "../context.ts";
import { isListed, readDistributor } from "../directory.ts";
import { epochState } from "../epoch-state.ts";
import { addressParam, answers, distributorParams } from "../openapi.ts";
import { asOf, behind, createPager, keyPart, pageQuery, readHead } from "../page.ts";
import { NEXT_POLICY_HASH, nextPolicyHash, readPolicies } from "../policies.ts";

const LONGEST_SEARCH = 100;

const listRoute = createRoute({
  method: "get", path: "/v1/distributors", tags: ["Distributors"], summary: "The public directory",
  request: {
    query: z.object({
      ...pageQuery,
      sort: z.enum(["recent", "claimed"]).default("recent").meta({
        description: "`recent`: the newest first. `claimed`: the most claimed first. Amounts of different assets are compared by their share of `maxPool`.",
      }),
      asset: addressParam.optional().meta({ description: "Only distributors that pay out this asset. The zero address stands for ETH." }),
      owner: addressParam.optional().meta({ description: "Only distributors of this owner. These include the ones that the directory leaves out." }),
      q: z.string().optional().meta({ description: "Part of a name or of the symbol of a token, or the start of an address. The address can be the one of the distributor, its owner or its token." }),
    }),
  },
  responses: answers("One page.", distributorsResponse, ["BAD_REQUEST"]),
});

const fundingsRoute = createRoute({
  method: "get", path: "/v1/distributors/{address}/fundings", tags: ["Distributors"], summary: "Funds that came in",
  description: "The newest first.",
  request: { params: distributorParams, query: z.object(pageQuery) },
  responses: answers("One page.", fundingsResponse, ["BAD_REQUEST", "DISTRIBUTOR_NOT_FOUND"]),
});

const newestFirst = createPager(z.tuple([keyPart.int64, keyPart.address]));
const mostClaimedFirst = createPager(z.tuple([keyPart.uint256, keyPart.address]));
const latestFundings = createPager(z.tuple([keyPart.int64, keyPart.int32]));

export function addDistributors(app: App, context: ApiContext): void {
  const { config, db } = context;

  app.openapi(listRoute, async (c) => {
    const { limit, cursor, sort, asset, owner, q } = c.req.valid("query");
    const head = await readHead(db);
    const last = alias(epochs, "last");
    const claimed = sql<string>`(select coalesce(sum(${epochs.claimed}), 0) from ${epochs} where ${epochs.distributor} = ${distributors.address})`;
    const limits = config.assets.map(({ address, maxPool }) => sql`when ${address} then ${maxPool > 0n ? maxPool : 1n}::numeric`);
    // The limits stand for about the same value in every asset, so they make amounts comparable.
    const worth = sql`div(${claimed} * 1000000000000000000, case ${distributors.asset} ${sql.join(limits, sql` `)} else 1 end)`.mapWith(BigInt);
    const after =
      sort === "recent"
        ? behind([distributors.createdBlock, distributors.address], newestFirst.after(cursor))
        : behind([worth, distributors.address], mostClaimedFirst.after(cursor));

    const rows = await db
      .select({ row: distributors, name: profiles.name, last, claimed, worth })
      .from(distributors)
      .leftJoin(profiles, eq(profiles.distributor, distributors.address))
      .leftJoin(policies, eq(policies.hash, NEXT_POLICY_HASH))
      .leftJoin(tokens, eq(tokens.address, sql`${policies.body} ->> 'token'`))
      .leftJoin(last, and(eq(last.distributor, distributors.address), eq(last.id, distributors.epochCount)))
      .where(and(
        owner === undefined ? await isListed(context) : eq(distributors.owner, owner),
        asset === undefined ? undefined : eq(distributors.asset, asset),
        q === undefined ? undefined : matches(q),
        after,
      ))
      .orderBy(desc(sort === "recent" ? distributors.createdBlock : worth), desc(distributors.address))
      .limit(limit + 1);
    const page =
      sort === "recent"
        ? newestFirst.cut(rows, limit, ({ row }) => [row.createdBlock, row.address])
        : mostClaimedFirst.cut(rows, limit, ({ row, worth: rank }) => [rank, row.address]);

    const policyOf = await readPolicies(db, page.rows.map(({ row }) => nextPolicyHash(row)));
    const found = page.rows.map((item) => ({ ...item, policy: policyOf(nextPolicyHash(item.row)) }));
    const assetOf = await readAssets(context, [...found.map(({ row }) => row.asset), ...tokensIn(found.map(({ policy }) => policy))]);
    const body: DistributorsResponse = {
      items: found.map(({ row, name, last: epoch, claimed: amount, policy }) => ({
        address: row.address,
        name,
        asset: assetOf(row.asset),
        recipients: recipientsOf(policy, assetOf),
        claimed: amount,
        lastEpoch: epoch === null ? null : { id: epoch.id, status: epochState(epoch, row.staleAfter, head.latestTime), periodEnd: Number(epoch.periodEnd) },
        nextPeriodEnd: policy === null ? null : Number(endOfRunningPeriod(row.nextPeriodStart, BigInt(policy.periodSeconds), head.latestTime)),
        createdAt: Number(row.createdTime),
      })),
      nextCursor: page.nextCursor,
      ...asOf(head),
    };
    return c.json(body, 200, { "Cache-Control": CACHE.list });
  });

  /** Names and symbols that contain the text, and addresses that start with it. */
  function matches(text: string): SQL | undefined {
    const wanted = cleanText(text, LONGEST_SEARCH).toLowerCase();
    if (wanted === "") return undefined;
    const token = sql`${policies.body} ->> 'token'`;
    const named = [profiles.name, tokens.symbol].map((column) => sql`position(${wanted} in lower(${column})) > 0`);
    const assets = config.assets.filter(({ symbol }) => symbol.toLowerCase().includes(wanted)).map(({ address }) => address);
    const addresses = /^0x[0-9a-f]*$/.test(wanted)
      ? [distributors.address, distributors.owner, token].map((column) => sql`starts_with(${column}, ${wanted})`)
      : [];
    return or(...named, ...addresses, inArray(distributors.asset, assets));
  }

  app.openapi(fundingsRoute, async (c) => {
    const { address } = c.req.valid("param");
    const { limit, cursor } = c.req.valid("query");
    const head = await readHead(db);
    await readDistributor(db, address);
    const rows = await db
      .select({ funding: fundings, splitter: { address: splitters.address, shareBps: splitters.shareBps } })
      .from(fundings)
      .leftJoin(splitters, and(eq(splitters.address, fundings.fromAddress), eq(splitters.distributor, fundings.distributor)))
      .where(and(eq(fundings.distributor, address), behind([fundings.blockNumber, fundings.logIndex], latestFundings.after(cursor))))
      .orderBy(desc(fundings.blockNumber), desc(fundings.logIndex))
      .limit(limit + 1);
    const page = latestFundings.cut(rows, limit, ({ funding }) => [funding.blockNumber, funding.logIndex]);
    const body: FundingsResponse = {
      items: page.rows.map(({ funding, splitter }) => ({
        txHash: funding.txHash,
        logIndex: funding.logIndex,
        from: funding.fromAddress,
        amount: String(funding.amount),
        splitter,
        blockNumber: String(funding.blockNumber),
        at: Number(funding.blockTime),
      })),
      nextCursor: page.nextCursor,
      ...asOf(head),
    };
    return c.json(body, 200, { "Cache-Control": CACHE.list });
  });
}

function endOfRunningPeriod(start: bigint, period: bigint, now: bigint): bigint {
  const passed = now < start ? 0n : (now - start) / period;
  return start + (passed + 1n) * period;
}
