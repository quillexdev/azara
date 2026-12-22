import { TEST_SETTINGS } from "@/test/settings.ts";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { endpointsOf, ENGINE_TEXT, factoryOf, fillIn, listText, placeholdersOf, VALUES } from "./values.ts";

const DAY = 86_400;
const CONFIG = {
  assets: ["ETH", "WETH", "USDG"].map((symbol) => ({
    address: "0x0000000000000000000000000000000000000000" as const, symbol, name: symbol, decimals: 18, maxPool: "1",
  })),
  periods: [DAY, 7 * DAY, 30 * DAY],
  limits: {
    roleDelay: 3 * 3_600, staleAfter: 1_800, minReviewPeriod: 7_200, maxReviewPeriod: 5 * DAY, minClaimWindow: 30 * DAY,
    maxClaimWindow: 365 * DAY, startRange: 0, maxShares: 0, maxExcluded: 0, maxTransfers: 0, maxRecipients: 0,
  },
};
const FACTORY = TEST_SETTINGS.NEXT_PUBLIC_FACTORY_ADDRESS;

test("puts a word before the last of several", () => {
  expect(listText([], "or")).toBe("");
  expect(listText(["ETH"], "or")).toBe("ETH");
  expect(listText(["ETH", "WETH"], "or")).toBe("ETH or WETH");
  expect(listText(["ETH", "WETH", "USDG"], "and")).toBe("ETH, WETH and USDG");
});

test("names every value of the configuration", () => {
  expect(Object.values(VALUES).map((read) => read(CONFIG))).toEqual([
    "ETH, WETH or USDG", "1 day, 7 days or 30 days", "3 hours", "30 minutes", "2 hours to 5 days", "30 days to 365 days",
  ]);
});

test("has words without a digit for a silent API", () => {
  for (const read of Object.values(VALUES)) expect(read(null)).toMatch(/^(a|one of) [a-z ]+$/);
});

test("ends every statement about the engine, because more text follows", () => {
  for (const text of Object.values(ENGINE_TEXT)) expect(text).toMatch(/^Second engine: .+\.$/);
});

test("knows the factory unless it isn't deployed or the server names another one", () => {
  expect(factoryOf({ config: { contractsReady: true }, isMismatched: false })).toEqual({ address: FACTORY, isConfirmed: true });
  expect(factoryOf({ config: null, isMismatched: false })).toEqual({ address: FACTORY, isConfirmed: false });
  expect(factoryOf({ config: { contractsReady: false }, isMismatched: false })).toEqual({ address: null, reason: "not-deployed" });
  expect(factoryOf({ config: { contractsReady: true }, isMismatched: true })).toEqual({ address: null, reason: "mismatch" });
  expect(factoryOf({ config: { contractsReady: false }, isMismatched: true })).toEqual({ address: null, reason: "mismatch" });
});

test("fills in every placeholder that the texts may use", () => {
  const listed = [...readFileSync(new URL("../../content/README.md", import.meta.url), "utf8").matchAll(/^\| `\{\{(\w+)\}\}`/gm)];
  const values = placeholdersOf(factoryOf({ config: { contractsReady: true }, isMismatched: false }));
  expect(Object.keys(values).sort()).toEqual(listed.map(([, name]) => name).sort());
  expect(fillIn("cast call {{FACTORY}} --rpc-url {{RPC_URL}}\n# {{FACTORY}}", values)).toBe(
    `cast call ${FACTORY} --rpc-url ${TEST_SETTINGS.NEXT_PUBLIC_RPC_URL}\n# ${FACTORY}`,
  );
  expect(fillIn("{{UNKNOWN}} {FACTORY} $1 $&", values)).toBe("{{UNKNOWN}} {FACTORY} $1 $&");
});

test("lists endpoints in groups, and short paths before the longer ones below them", () => {
  const of = (summary: string, ...tags: string[]) => ({ summary, tags });
  const endpoints = endpointsOf({
    "/v1/config": { get: of("Settings", "Site") },
    "/v1/distributors/{address}/fundings": { get: of("Funds", "Distributors") },
    "/v1/distributors": { get: of("Directory", "Distributors") },
    "/v1/policies": { post: of("Hand in", "Files"), get: of("Read", "Files") },
    "/v1/openapi.json": { get: of("This document", "Site") },
  });
  expect(endpoints.map(({ method, path }) => `${method} ${path}`)).toEqual([
    "GET /v1/config", "GET /v1/openapi.json", "GET /v1/distributors", "GET /v1/distributors/{address}/fundings",
    "GET /v1/policies", "POST /v1/policies",
  ]);
  expect(endpoints[0]).toEqual({ method: "GET", path: "/v1/config", summary: "Settings" });
});

test("keeps the name of a factory that doesn't exist yet", () => {
  expect(placeholdersOf({ address: null, reason: "not-deployed" }).FACTORY).toBe("FACTORY_ADDRESS");
});
