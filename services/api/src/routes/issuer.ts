// What the owner of a distributor can change with a signature, without a transaction.
import { cleanText } from "@azara/chain/token";
import { epochJobs, profiles } from "@azara/db/schema";
import { AzaraError } from "@azara/protocol";
import { acceptedResponse, profileRequest, retryRequest, SIGNATURE_TYPES, signatureDomain } from "@azara/protocol/api";
import { createRoute } from "@hono/zod-openapi";
import { and, eq, sql } from "drizzle-orm";
import { hashTypedData } from "viem";
import { CACHE } from "../caching.ts";
import type { ApiContext, App } from "../context.ts";
import { readDistributor } from "../directory.ts";
import { answers, distributorParams } from "../openapi.ts";
import { checkDeadline, checkOwner } from "../signatures.ts";

const LONGEST_NAME = 40;
const LONGEST_DESCRIPTION = 280;
const LONGEST_WEBSITE = 200;
const HOW_TO_SIGN =
  "Signed by the owner as EIP-712 typed data, with the domain `{ name: \"Azara\", version: \"1\", chainId, verifyingContract }`, " +
  "where `verifyingContract` is the distributor. Contract wallets sign as ERC-1271 describes.";

const profileRoute = createRoute({
  method: "post", path: "/v1/distributors/{address}/profile", tags: ["Distributors"], summary: "Name a distributor",
  description: `${HOW_TO_SIGN} The type is \`Profile(string name,string description,string website,uint256 nonce,uint256 deadline)\`. \`nonce\` is the \`profileNonce\` of the distributor.`,
  request: { params: distributorParams, body: { required: true, content: { "application/json": { schema: profileRequest } } } },
  responses: answers("The profile is public now.", acceptedResponse, [
    "BAD_REQUEST", "DISTRIBUTOR_NOT_FOUND", "SIGNATURE_INVALID", "SIGNATURE_EXPIRED", "NOT_OWNER",
  ]),
});

const retryRoute = createRoute({
  method: "post", path: "/v1/distributors/{address}/retry", tags: ["Distributors"], summary: "Propose a stopped period again",
  description: `For a period whose epoch the owner cancelled. ${HOW_TO_SIGN} The type is \`Retry(uint256 periodStart,uint256 nonce,uint256 deadline)\`. \`nonce\` is the number of the cancelled epoch.`,
  request: { params: distributorParams, body: { required: true, content: { "application/json": { schema: retryRequest } } } },
  responses: answers("The publisher computes the period again.", acceptedResponse, [
    "BAD_REQUEST", "DISTRIBUTOR_NOT_FOUND", "SIGNATURE_INVALID", "SIGNATURE_EXPIRED", "NOT_OWNER", "RETRY_NOT_ALLOWED",
  ]),
});

export function addIssuer(app: App, context: ApiContext): void {
  const { config, db } = context;

  app.openapi(profileRoute, async (c) => {
    const { address } = c.req.valid("param");
    const { name, description, website, nonce, deadline, signature } = c.req.valid("json");
    await readDistributor(db, address);
    checkDeadline(deadline);
    const [known] = await db.select({ nonce: profiles.nonce }).from(profiles).where(eq(profiles.distributor, address));
    const next = (known?.nonce ?? 0n) + 1n;
    if (BigInt(nonce) !== next) throw new AzaraError("SIGNATURE_EXPIRED");
    const texts = cleanProfile(name, description, website);
    const signer = await checkOwner(context, address, hashTypedData({
      domain: signatureDomain(config.chainId, address), types: SIGNATURE_TYPES, primaryType: "Profile",
      message: { name, description, website, nonce: next, deadline: BigInt(deadline) },
    }), signature);

    const stored = await db
      .insert(profiles)
      .values({ distributor: address, ...texts, signer, nonce: next })
      .onConflictDoUpdate({
        target: profiles.distributor,
        set: { ...texts, signer, nonce: next, updatedAt: sql`now()` },
        setWhere: eq(profiles.nonce, next - 1n), // of two requests at the same moment only one counts
      })
      .returning({ nonce: profiles.nonce });
    if (stored.length === 0) throw new AzaraError("SIGNATURE_EXPIRED");
    return c.json({ ok: true as const }, 200, { "Cache-Control": CACHE.never });
  });

  app.openapi(retryRoute, async (c) => {
    const { address } = c.req.valid("param");
    const { periodStart, nonce, deadline, signature } = c.req.valid("json");
    const { nextPeriodStart } = await readDistributor(db, address);
    checkDeadline(deadline);
    const stopped = and(
      eq(epochJobs.distributor, address), eq(epochJobs.periodStart, nextPeriodStart),
      eq(epochJobs.state, "held"), eq(epochJobs.lastErrorCode, "CANCELLED_BY_ISSUER"),
    );
    const [job] = await db.select({ epochId: epochJobs.epochId }).from(epochJobs).where(stopped);
    const epochId = job?.epochId ?? null;
    if (epochId === null || BigInt(periodStart) !== nextPeriodStart || BigInt(nonce) !== BigInt(epochId)) {
      throw new AzaraError("RETRY_NOT_ALLOWED");
    }
    await checkOwner(context, address, hashTypedData({
      domain: signatureDomain(config.chainId, address), types: SIGNATURE_TYPES, primaryType: "Retry",
      message: { periodStart: nextPeriodStart, nonce: BigInt(epochId), deadline: BigInt(deadline) },
    }), signature);

    // The ID stays, because it tells the publisher which cancelled epoch it may replace.
    const released = await db
      .update(epochJobs)
      .set({ state: "building", lastErrorCode: null, lastError: null, nextRunAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(stopped, eq(epochJobs.epochId, epochId)))
      .returning({ epochId: epochJobs.epochId });
    if (released.length === 0) throw new AzaraError("RETRY_NOT_ALLOWED");
    return c.json({ ok: true as const }, 200, { "Cache-Control": CACHE.never });
  });
}

/** What pages show. The signature covers the texts as they came, only what is stored gets cleaned. */
function cleanProfile(name: string, description: string, website: string) {
  const oneLine = (text: string, longest: number) => cleanText(text.replace(/\s+/g, " "), longest);
  const texts = { name: oneLine(name, LONGEST_NAME), description: oneLine(description, LONGEST_DESCRIPTION) };
  if (texts.name === "") throw new AzaraError("BAD_REQUEST", "name: must have a visible character");
  if (website === "") return { ...texts, website: null };
  const { href, username, password } = new URL(website);
  if (username !== "" || password !== "") throw new AzaraError("BAD_REQUEST", "website: must not contain a user name");
  if (href.length > LONGEST_WEBSITE) throw new AzaraError("BAD_REQUEST", `website: must be at most ${LONGEST_WEBSITE} characters`);
  return { ...texts, website: href };
}
