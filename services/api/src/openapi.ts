// Describes the API for programs. Everything comes from the Zod schemas that check requests and
// answers, so the description can't differ from what the routes do.
import type { Address, Hex } from "@azara/protocol";
import {
  acceptedResponse, accountPayoutsResponse, assetSchema, configResponse, costsSchema, distributorResponse,
  distributorsResponse, distributorSummarySchema, engineLevelSchema, epochResponse, epochsResponse, epochStatusSchema,
  errorResponse, fundingsResponse, gateSchema, launchResponse, launchStepSchema, payoutsResponse, payoutStatusSchema,
  policyCreatedResponse, preflightResponse, profileRequest, proofResponse, recipientsSchema, retryRequest, statsResponse,
  statusResponse, verdictSchema,
} from "@azara/protocol/api";
import type { ApiCode } from "@azara/protocol/errors";
import { createRoute } from "@hono/zod-openapi";
import { z } from "zod";
import type { App } from "./context.ts";
import { FIELD_TEXTS, SCHEMA_TEXTS } from "./descriptions.ts";
import { BODY_ERRORS, ERRORS } from "./errors.ts";

export const policySchema = distributorResponse.shape.policy.unwrap();

/** Every schema that gets a name of its own in the document. All others are written out where they are used. */
const NAMED: Record<string, z.ZodType> = {
  Address: assetSchema.shape.address,
  Hash: proofResponse.shape.proof.element,
  Amount: proofResponse.shape.amount,
  Seconds: distributorSummarySchema.shape.createdAt,
  Asset: assetSchema,
  Config: configResponse,
  Stats: statsResponse,
  EpochStatus: epochStatusSchema,
  Recipients: recipientsSchema,
  Policy: policySchema,
  DistributorSummary: distributorSummarySchema,
  DistributorPage: distributorsResponse,
  Distributor: distributorResponse,
  Funding: fundingsResponse.shape.items.element,
  FundingPage: fundingsResponse,
  EpochSummary: epochsResponse.shape.items.element,
  EpochPage: epochsResponse,
  Epoch: epochResponse,
  EngineLevel: engineLevelSchema,
  Claim: payoutsResponse.shape.items.element.shape.claim.unwrap(),
  Payout: payoutsResponse.shape.items.element,
  PayoutPage: payoutsResponse,
  Proof: proofResponse,
  PayoutStatus: payoutStatusSchema,
  AccountPayout: accountPayoutsResponse.shape.items.element,
  AccountPayoutPage: accountPayoutsResponse,
  Preflight: preflightResponse,
  Verdict: verdictSchema,
  Status: statusResponse,
  LaunchStep: launchStepSchema,
  Costs: costsSchema,
  Gate: gateSchema,
  Launch: launchResponse,
  PolicyCreated: policyCreatedResponse,
  ProfileRequest: profileRequest,
  RetryRequest: retryRequest,
  Accepted: acceptedResponse,
  Error: errorResponse,
};
for (const [id, schema] of Object.entries(NAMED)) z.globalRegistry.add(schema, { id });

// --------------------------------------------------------- parameters

const EXAMPLE_ADDRESS = "0x1111111111111111111111111111111111111111";

/** Accepts capital letters, as wallets show them. */
export const addressParam = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "must be an address")
  .transform((value) => value.toLowerCase() as Address);

const hashParam = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "must be a 32-byte hash")
  .transform((value) => value.toLowerCase() as Hex);

export function addressParams(description: string) {
  return z.object({ address: addressParam.meta({ description, example: EXAMPLE_ADDRESS }) });
}

export function hashParams<Name extends string>(name: Name, description: string) {
  return z.object({ [name]: hashParam.meta({ description }) } as Record<Name, typeof hashParam>);
}

export const distributorParams = addressParams("The distributor.");
export const epochParams = distributorParams.extend({
  // The database stores it in four bytes.
  id: z.coerce.number().int().min(1).max(2_147_483_647).meta({ description: "The number of the epoch. The first one is 1." }),
});

// ------------------------------------------------------------ answers

/** Any route can end this way. */
const COMMON: readonly ApiCode[] = ["RATE_LIMITED", "UPSTREAM_UNAVAILABLE", "INTERNAL"];

const failure = (description: string) => ({ description, content: { "application/json": { schema: errorResponse } } });

/** One answer for each status, because several codes can share one. */
function refusals(codes: readonly ApiCode[]) {
  const byStatus = Map.groupBy([...codes, ...COMMON], (code) => ERRORS[code].status);
  return Object.fromEntries(
    [...byStatus].map(([status, same]) => [
      status,
      {
        ...failure(same.map((code) => `\`${code}\`: ${ERRORS[code].message}`).join(" ")),
        ...(status === 429
          ? { headers: { "Retry-After": { description: "Seconds to wait.", required: true, schema: { type: "integer" as const } } } }
          : {}),
      },
    ]),
  );
}

/**
 * The answers of a route: JSON of one shape, or one of the errors that `codes` names. The type
 * mentions only the first, because errors are thrown and never returned.
 */
export function answers<Schema extends z.ZodType>(
  description: string,
  schema: Schema,
  codes: readonly ApiCode[] = [],
): { 200: { description: string; content: { "application/json": { schema: Schema } } } } {
  return { 200: { description, content: { "application/json": { schema } } }, ...refusals(codes) };
}

/** For a route that takes a body. */
export function bodyAnswers<Schema extends z.ZodType>(description: string, schema: Schema, codes: readonly ApiCode[]): ReturnType<typeof answers<Schema>> {
  const unread = Object.fromEntries(Object.entries(BODY_ERRORS).map(([status, message]) => [status, failure(`\`BAD_REQUEST\`: ${message}`)]));
  return { ...unread, ...answers(description, schema, ["BAD_REQUEST", ...codes]) };
}

/** For a route that sends text as it was stored. The type leaves the content out, so that it can return any `Response`. */
export function rawAnswers(
  description: string,
  content: Record<string, { schema: object }>,
  codes: readonly ApiCode[] = [],
): { 200: { description: string } } {
  const answer = { description, content };
  return { 200: answer, ...refusals(codes) };
}

export const TEXT = { "text/plain": { schema: { type: "string" } } };

// ----------------------------------------------------------- document

const ABOUT = `Revenue payouts that anyone can recompute.

Token amounts, weights and block numbers are decimal strings. Times are numbers, in seconds since 1970. Addresses in answers are lowercase. Any website can call the \`GET\` paths. The \`POST\` paths are for Azara's own website.

One IP address can make 120 \`GET\` and 10 \`POST\` requests per minute. All addresses of an IPv6 network of the size /64 count as one.`;

const TAGS = [
  { name: "Site", description: "Settings, totals and the state of the system." },
  { name: "Distributors", description: "The directory, single distributors and what their owners can sign." },
  { name: "Epochs", description: "Single epochs, their payouts and proofs." },
  { name: "Accounts", description: "What an address can claim." },
  { name: "Files", description: "Ledgers, results and rules. They are found by their hash and never change." },
  { name: "Tokens", description: "Whether shares can be computed from a token." },
];

const documentRoute = createRoute({
  method: "get", path: "/v1/openapi.json", tags: ["Site"], summary: "This document",
  responses: rawAnswers("An OpenAPI 3.1 document.", { "application/json": { schema: { type: "object" } } }),
});

/** Serves the description of every route that was added to `app`, no matter when. */
export function addDocument(app: App, version: string): void {
  let text: string | undefined;
  app.openapi(documentRoute, (c) => {
    text ??= JSON.stringify(writeDocument(app, version));
    return c.body(text, 200, { "Cache-Control": "public, max-age=300", "Content-Type": "application/json" });
  });
}

function writeDocument(app: App, version: string): object {
  const document = app.getOpenAPI31Document({
    openapi: "3.1.0", info: { title: "Azara API", version, description: ABOUT }, tags: TAGS,
    security: [], // nobody needs a key
  });
  // The generator of the routes can't express "a named schema or null". Zod can.
  return { ...document, components: { schemas: describeSchemas() } };
}

type JsonSchema = {
  description?: string; properties?: Record<string, JsonSchema>; items?: JsonSchema; anyOf?: JsonSchema[]; oneOf?: JsonSchema[]; [key: string]: unknown;
};

function describeSchemas(): Record<string, JsonSchema> {
  const { schemas } = z.toJSONSchema(z.globalRegistry, { uri: (id) => `#/components/schemas/${id}` }) as { schemas: Record<string, JsonSchema> };
  for (const schema of Object.values(schemas)) {
    delete schema.$schema;
    delete schema.$id;
    for (const [field, text] of Object.entries(FIELD_TEXTS)) {
      const property = schema.properties?.[field];
      if (property !== undefined) property.description = text;
    }
  }
  for (const [path, text] of Object.entries(SCHEMA_TEXTS)) {
    const [name = "", ...fields] = path.split(".");
    const named = schemas[name];
    const found = fields.reduce((parents, field) => parents.flatMap((parent) => fieldsOf(parent, field)), named === undefined ? [] : [named]);
    if (found.length === 0) throw new Error(`the document has no ${path} to describe`);
    for (const schema of found) schema.description = text;
  }
  return schemas;
}

/** The fields with this name: of an object, of the items in a list, or of any variant. */
function fieldsOf(schema: JsonSchema, field: string): JsonSchema[] {
  const own = schema.properties?.[field];
  const { items, anyOf = [], oneOf = [] } = schema;
  const inner = [...(items === undefined ? [] : [items]), ...anyOf, ...oneOf];
  return [...(own === undefined ? [] : [own]), ...inner.flatMap((part) => fieldsOf(part, field))];
}
