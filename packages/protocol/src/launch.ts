// The launch: its steps in order, and what the API says about them. `ops` works through them and
// /launch shows them. See docs/15 section 5.
//
// All of it stays in this file, because the scripts of the production website must not name the
// test network. So the website loads it only for the page that shows the launch.
import { z } from "zod";
import { address, amount, hash, seconds } from "./fields.ts";

export const TESTNET_STEPS = [
  { id: "T1", label: "Wait for testnet funds" },
  { id: "T2", label: "Deploy the factory" },
  { id: "T3", label: "Check the deployed contract" },
  { id: "T4", label: "Deploy the test assets and share out gas" },
  { id: "T5", label: "Verify the source code in the explorer" },
  { id: "T6", label: "Run the acceptance tests" },
  { id: "T7", label: "Watch the test network for 72 hours" },
  { id: "T8", label: "Check everything that mainnet requires" },
] as const;

export const MAINNET_STEPS = [
  { id: "M1", label: "Wait until the test network has passed" },
  { id: "M2", label: "Wait for mainnet funds" },
  { id: "M3", label: "Deploy, check and verify the factory" },
  { id: "M4", label: "Share out gas and wait for every service" },
  { id: "M5", label: "Pay out a first small epoch" },
  { id: "M6", label: "Open the site" },
] as const;

export type LaunchStepId = (typeof TESTNET_STEPS)[number]["id"] | (typeof MAINNET_STEPS)[number]["id"];

// ----------------------------------------------------------- answers

export const launchStepSchema = z.object({
  /** T1 to T8 on the testnet, M1 to M6 on mainnet. */
  id: z.string(),
  label: z.string(),
  state: z.enum(["pending", "running", "done", "waiting", "needs_agent"]),
  startedAt: seconds.nullable(),
  finishedAt: seconds.nullable(),
  transactions: z.array(hash),
  /** What it is doing, or why it stopped. */
  detail: z.string().nullable(),
});

export const gateSchema = z.object({
  passed: z.boolean(),
  checkedAt: seconds.nullable(),
  items: z.array(z.object({ id: z.string(), label: z.string(), passed: z.boolean(), detail: z.string() })),
});

/** What an amount is for. The parts add up to it. */
export const costsSchema = z.object({
  /** Creating the contracts. */
  deployWei: amount,
  testsWei: amount,
  /** The first small payout, which shows that everything works. */
  canaryWei: amount,
  /** Gas for 90 days of payouts. */
  reserveWei: amount,
});

export const launchResponse = z.object({
  commit: z.string(),
  testnet: z.object({
    state: z.enum(["waiting_for_funds", "running", "soaking", "done", "needs_agent"]),
    chainId: z.number().int(),
    address,
    requiredWei: amount,
    costs: costsSchema,
    balanceWei: amount,
    /** When the 72 hours of watching end. */
    soakEndsAt: seconds.nullable(),
    steps: z.array(launchStepSchema),
  }),
  gate: gateSchema,
  mainnet: z.object({
    state: z.enum(["locked", "waiting_for_funds", "running", "done", "needs_agent"]),
    /** The address and the amount stay hidden until the gate has passed. */
    address: address.nullable(),
    requiredWei: amount.nullable(),
    costs: costsSchema.nullable(),
    balanceWei: amount.nullable(),
    siteUrl: z.url().nullable(),
    steps: z.array(launchStepSchema),
  }),
});

/** What staging and production tell each other, signed. See docs/07 section 3. */
export const peerLaunchResponse = z.object({
  env: z.enum(["rehearsal", "staging", "production"]),
  commit: z.string(),
  gate: gateSchema,
  funding: z.object({ address, requiredWei: amount, costs: costsSchema, balanceWei: amount }).nullable(),
  siteOpen: z.boolean(),
  /** The address of the website. */
  siteUrl: z.url().optional(),
  steps: z.array(launchStepSchema),
});

export type Costs = z.infer<typeof costsSchema>;
export type LaunchStep = z.infer<typeof launchStepSchema>;
export type Gate = z.infer<typeof gateSchema>;
export type LaunchResponse = z.infer<typeof launchResponse>;
export type PeerLaunchResponse = z.infer<typeof peerLaunchResponse>;
