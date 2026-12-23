import { describe, expect, it } from "vitest";
import { z } from "zod";
import { chainVariables, listMaxPools, maxPoolOf, readChainConfig } from "./config.ts";

const USD = "0x00000000000000000000000000000000000000aa";

const production = {
  APP_ENV: "production",
  CHAIN_ID: "4663",
  FACTORY_ADDRESS: "0x000000000000000000000000000000000000Fac7",
  SUPPORTED_ASSETS: "ETH,WETH,USDG",
  MAX_POOL: "ETH=2,WETH=2,USDG=5000",
  ALLOWED_PERIODS: "86400,604800,2592000",
  SAFE_MODE: "tag",
  EXPLORER_URL: "https://robinhoodchain.blockscout.com",
  EXPLORER_API_URL: "",
};

const read = (variables: Record<string, string>) => readChainConfig(z.object(chainVariables).parse(variables));

describe("readChainConfig", () => {
  it("reads production", () => {
    const config = read(production);
    expect(config.assets.map(({ symbol, maxPool }) => [symbol, maxPool])).toEqual([
      ["ETH", 2n * 10n ** 18n],
      ["WETH", 2n * 10n ** 18n],
      ["USDG", 5_000n * 10n ** 6n],
    ]);
    expect(config).toMatchObject({
      factory: "0x000000000000000000000000000000000000fac7",
      olderFactories: [],
      allowedPeriods: [86_400n, 604_800n, 2_592_000n],
      safeMode: { kind: "tag" },
      explorerApiUrl: null,
      requestsPerSecond: 5,
      maxTransfers: 500_000,
      maxRecipients: 100_000,
    });
  });

  it("reads the factories that were replaced", () => {
    const OLDER_FACTORIES = " 0x00000000000000000000000000000000000000AA,0x00000000000000000000000000000000000000bb ";
    expect(read({ ...production, OLDER_FACTORIES }).olderFactories).toEqual([USD, "0x00000000000000000000000000000000000000bb"]);
    expect(() => read({ ...production, OLDER_FACTORIES: "0x12" })).toThrow();
  });

  it("adds test assets outside production", () => {
    const config = read({
      ...production, APP_ENV: "rehearsal", CHAIN_ID: "46630", SAFE_MODE: "age", SAFE_LAG_SECONDS: "5",
      SUPPORTED_ASSETS: `ETH,SUSD:${USD}:6:Staging USD`, MAX_POOL: "ETH=2,SUSD=5000",
    });
    expect(config.assets[1]).toEqual({ address: USD, symbol: "SUSD", name: "Staging USD", decimals: 6, maxPool: 5_000_000_000n });
    expect(config.safeMode).toEqual({ kind: "age", seconds: 5n });
    expect(maxPoolOf(config, USD)).toBe(5_000_000_000n);
    expect(listMaxPools(config)).toEqual({ ETH: "2000000000000000000", SUSD: "5000000000" });
  });

  it.each([
    ["a chain of another environment", { CHAIN_ID: "46630" }],
    ["test assets in production", { SUPPORTED_ASSETS: `SUSD:${USD}:6:Staging USD`, MAX_POOL: "SUSD=1" }],
    ["an unknown asset", { SUPPORTED_ASSETS: "ETH,DOGE", MAX_POOL: "ETH=1,DOGE=1" }],
    ["an asset without a limit", { MAX_POOL: "ETH=2,WETH=2" }],
    ["a broken address", { FACTORY_ADDRESS: "0x12" }],
    ["a broken period list", { ALLOWED_PERIODS: "1 day" }],
  ])("rejects %s", (_, change) => {
    expect(() => read({ ...production, ...change })).toThrow();
  });

  it.each([
    ["ETH=two,WETH=2,USDG=5000", "MAX_POOL: the amount for entry 1 of SUPPORTED_ASSETS is wrong, enter a number such as 1.5"],
    ["ETH=2,WETH=2,USDG=1.0000001", "MAX_POOL: the amount for entry 3 of SUPPORTED_ASSETS is wrong, use at most 6 decimal places"],
    ["ETH=,WETH=2,USDG=5000", "MAX_POOL: entry 1 has to look like ETH=2, once for each asset"],
    ["ETH=2,WETH=2,USDG=5,000", "MAX_POOL: entry 4 has to look like ETH=2, once for each asset"],
    ["ETH=2,WETH=2,USDG=5000,ETH=3", "MAX_POOL: entry 4 has to look like ETH=2, once for each asset"],
    ["ETH=2=3,WETH=2,USDG=5000", "MAX_POOL: entry 1 has to look like ETH=2, once for each asset"],
  ])("names the variable, but not its value, when a limit is wrong: %s", (MAX_POOL, message) => {
    expect(() => read({ ...production, MAX_POOL })).toThrow(message);
  });

  it("pays nothing out in an asset it doesn't know", () => {
    expect(maxPoolOf(read(production), USD)).toBe(0n);
  });
});
