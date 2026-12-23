import { openDatabase } from "@azara/db";
import type { Logger } from "@azara/shared";
import { expect, it } from "vitest";
import { createApp } from "./app.ts";
import { COMMIT, rpc, send, WEB_ORIGIN } from "./testing/world.ts";

type Schema = { $ref?: string; description?: string; properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[]; oneOf?: Schema[] };
type Operation = {
  summary?: string; description?: string; tags?: string[]; parameters?: { name: string; in: string; description?: string; schema: Schema }[];
  requestBody?: { required: boolean }; responses: Record<string, { description: string; content?: Record<string, { schema?: Schema }> }>;
};
type Document = { openapi: string; info: { version: string }; tags: { name: string }[]; paths: Record<string, Record<string, Operation>>; components: { schemas: Record<string, Schema> } };

const client = rpc();
const app = createApp({
  config: {
    appEnv: "production", chainId: 4_663, factory: `0x${"f".repeat(40)}`, olderFactories: [], allowedPeriods: [], safeMode: { kind: "tag" },
    explorerUrl: null, explorerApiUrl: null, requestsPerSecond: 5, assets: [], maxTransfers: 500_000, maxRecipients: 100_000,
  },
  db: openDatabase({ url: "postgres://127.0.0.1:1/azara" }).db, client, strangers: client, explorer: null,
  log: { info: () => undefined } as unknown as Logger, commit: COMMIT, webOrigin: WEB_ORIGIN, hidden: [], peerSecret: null, siteKey: null,
});
const text = await (await send(app, "/v1/openapi.json")).text();
const document = JSON.parse(text) as Document;
const operations = Object.entries(document.paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, operation]) => ({ name: `${method} ${path}`, operation })));

it("describes every endpoint of docs/07, and no other", () => {
  expect(document.openapi).toBe("3.1.0");
  expect(document.info.version).toBe("1.0.0");
  expect(operations.map(({ name }) => name).sort()).toEqual([
    "get /v1/accounts/{address}/payouts",
    "get /v1/config",
    "get /v1/distributors",
    "get /v1/distributors/{address}",
    "get /v1/distributors/{address}/epochs",
    "get /v1/distributors/{address}/epochs/{id}",
    "get /v1/distributors/{address}/epochs/{id}/payouts",
    "get /v1/distributors/{address}/epochs/{id}/proof/{account}",
    "get /v1/distributors/{address}/fundings",
    "get /v1/launch",
    "get /v1/ledgers/{dataHash}",
    "get /v1/ledgers/{dataHash}/result",
    "get /v1/openapi.json",
    "get /v1/policies/{hash}",
    "get /v1/stats",
    "get /v1/status",
    "get /v1/tokens/{address}/preflight",
    "post /v1/distributors/{address}/profile",
    "post /v1/distributors/{address}/retry",
    "post /v1/policies",
  ]);
});

it("says what each endpoint is for, what it takes and how it can fail", () => {
  const tags = document.tags.map(({ name }) => name);
  for (const { name, operation } of operations) {
    expect(operation.summary, name).toMatch(/^[A-Z][^.]+$/);
    expect(tags, name).toContain(operation.tags?.[0]);
    expect(Object.keys(operation.responses), name).toEqual(expect.arrayContaining(["200", "429", "500", "503"]));
    for (const [status, { description, content }] of Object.entries(operation.responses)) {
      expect(description, `${name} ${status}`).toMatch(/\.$/);
      expect(Object.keys(content ?? {}), `${name} ${status}`).toHaveLength(1);
      if (status !== "200") expect(content?.["application/json"]?.schema, `${name} ${status}`).toEqual({ $ref: "#/components/schemas/Error" });
    }
    const inPath = [...name.matchAll(/\{(\w+)\}/g)].map(([, parameter]) => parameter);
    expect((operation.parameters ?? []).filter((parameter) => parameter.in === "path").map((parameter) => parameter.name), name).toEqual(inPath);
    for (const parameter of operation.parameters ?? []) expect(parameter.description, `${name} ${parameter.name}`).toMatch(/\.$/);
    if (!name.startsWith("post")) continue;
    expect(operation.requestBody?.required, name).toBe(true);
    expect(Object.keys(operation.responses), name).toEqual(expect.arrayContaining(["400", "413", "415"]));
  }
});

it("explains every field, and refers only to schemas that exist", () => {
  const { schemas } = document.components;
  const unexplained: string[] = [];
  const visit = (schema: Schema, path: string) => {
    for (const [field, inner] of Object.entries(schema.properties ?? {})) {
      const isExplained = [inner, inner.items ?? {}, ...(inner.anyOf ?? [])].some(({ description, $ref }) => description !== undefined || $ref !== undefined);
      if (!isExplained && !inner.properties && !inner.items?.properties) unexplained.push(`${path}.${field}`);
      visit(inner, `${path}.${field}`);
    }
    for (const inner of [schema.items ?? {}, ...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) if (Object.keys(inner).length > 0) visit(inner, path);
  };
  for (const [name, schema] of Object.entries(schemas)) visit(schema, name);
  expect(unexplained).toEqual([]);
  for (const [, name = ""] of text.matchAll(/"\$ref":"([^"]*)"/g)) {
    expect(name).toMatch(/^#\/components\/schemas\/\w+$/);
    expect(schemas).toHaveProperty(name.split("/").at(-1) ?? "");
  }
  expect(text).not.toContain("__shared");
});
