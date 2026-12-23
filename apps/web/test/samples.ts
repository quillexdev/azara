// Answers of the API for tests that need one and don't care which.
import type { Address } from "@azara/protocol";
import type { ConfigResponse, PreflightResponse } from "@azara/protocol/api";

const DAY = 86_400;

export const ETH = { address: `0x${"00".repeat(20)}`, symbol: "ETH", name: "Ether", decimals: 18, maxPool: "2000000000000000000" } as const;
export const USDG = { address: `0x${"d0".repeat(20)}`, symbol: "USDG", name: "Global Dollar", decimals: 6, maxPool: "5000000000" } as const;

/** Production, as docs/03 section 4 and docs/13 section 5 describe it. */
export const PRODUCTION: ConfigResponse = {
  env: "production", chainId: 4663, factory: `0x${"fa".repeat(20)}`, contractsReady: true, siteOpen: true, notice: null, explorerUrl: "https://explorer.example",
  operators: { publisher: `0x${"a1".repeat(20)}`, attester: `0x${"a2".repeat(20)}` },
  assets: [ETH, USDG],
  periods: [DAY, 7 * DAY, 30 * DAY],
  limits: {
    roleDelay: 7 * DAY, staleAfter: 3 * DAY, minReviewPeriod: DAY / 2, maxReviewPeriod: 7 * DAY, minClaimWindow: 30 * DAY,
    maxClaimWindow: 365 * DAY, startRange: 31 * DAY, maxShares: 500, maxExcluded: 200, maxTransfers: 100_000, maxRecipients: 100_000,
  },
  version: "1.0.0", commit: "c0".repeat(20),
};

export const ROSE: Address = `0x${"70".repeat(20)}`;
export const [POOL, BURN]: [Address, Address] = [`0x${"b1".repeat(20)}`, `0x${"dead".padStart(40, "0")}`];

/** A token that is quiet enough for a week, and too busy for a month. */
export const ROSE_CHECK: PreflightResponse = {
  token: { address: ROSE, symbol: "ROSE", name: "Rose", decimals: 18 }, eligible: true, reasons: [], totalSupply: "1000000", transfers24h: 5_000,
  projections: [
    { periodSeconds: DAY, transfers: 5_000, fits: true }, { periodSeconds: 7 * DAY, transfers: 35_000, fits: true },
    { periodSeconds: 30 * DAY, transfers: 150_000, fits: false },
  ],
  contracts: [
    { address: POOL, name: "Uniswap pool", balance: "400000", shareOfSupplyBps: 4_000, isBurn: false },
    { address: BURN, name: null, balance: "100000", shareOfSupplyBps: 1_000, isBurn: true },
  ],
  contractsAmong: "largest-holders", asOfBlock: "20000000", asOfTime: 1_800_000_000,
};
