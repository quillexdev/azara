import type { Address } from "@azara/protocol";
import type { PreflightReason } from "@azara/protocol/api";

export type Scenario =
  | "live" | "empty" | "waiting" | "closed" | "mismatch" | "down"
  | "launch-running" | "launch-stuck" | "launch-failed" | "launch-locked" | "launch-mainnet" | "launch-mainnet-stuck" | "launch-done";
export const SCENARIOS: readonly Scenario[];

export type Fixture = {
  /** The base address of the API. The RPC is at `/rpc` below it. */
  url: string;
  close: () => Promise<void>;
};

export function startFixture(options?: { port?: number; scenario?: Scenario }): Promise<Fixture>;

/** Has payouts in every state, and is the issuer of the first distributors. */
export const VISITOR: Address;

/** Is owed something, and has no ETH for gas. */
export const PENNILESS: Address;

/** Tokens that the preflight refuses, by the reason it gives. */
export const UNUSABLE_TOKENS: Record<PreflightReason, Address>;
