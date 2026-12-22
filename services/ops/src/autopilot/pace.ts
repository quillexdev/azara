// How long the autopilot waits for things. The rehearsal goes through the same launch in minutes.
import type { AppEnv } from "@azara/chain/config";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 3_600;
const DAY = 86_400;

/** What a test distributor is created with, and how long to wait for it. All of it in seconds. */
export type Timing = {
  period: bigint;
  reviewPeriod: bigint;
  claimWindow: bigint;
  /** What it needs until it exists and has money. A period that ends before that is skipped. */
  headStart: bigint;
  /** After this long without an epoch that opens, something is wrong. */
  patience: number;
};

export type Pace = {
  /** Between two looks at the balance of the Treasury. */
  balanceMs: number;
  /** After a failure, and between two looks at a step that has given up. */
  retryMs: number;
  /** Between two looks at the chain or at the other services. */
  pollMs: number;
  /** How long the other services may take to start or to notice the contracts. */
  servicesMs: number;
  /** Between two checks of what mainnet requires. */
  gateMs: number;
  /** Between two questions to the other environment. */
  peerMs: number;
  soak: Timing & { seconds: number };
  /** The first payout of production, and its practice runs. */
  canary: Timing;
  /** Between two comparisons of the database with the contracts. */
  driftMs: number;
};

const SOAK_SECONDS = 72 * HOUR;

/** `soakSeconds` comes from the variables, and only the rehearsal may have it. */
export function paceOf(appEnv: AppEnv, soakSeconds: number | null): Pace {
  if (appEnv === "rehearsal") {
    const timing: Timing = { period: 60n, reviewPeriod: 15n, claimWindow: 60n, headStart: 20n, patience: 600 };
    return {
      balanceMs: 5 * SECOND, retryMs: 5 * SECOND, pollMs: 2 * SECOND, servicesMs: 3 * MINUTE, gateMs: MINUTE, peerMs: MINUTE, driftMs: 30 * SECOND,
      soak: { ...timing, seconds: soakSeconds ?? 300 },
      canary: { ...timing, claimWindow: BigInt(HOUR) },
    };
  }
  if (soakSeconds !== null) throw new Error("SOAK_SECONDS is only for the rehearsal, this environment always takes 72 hours");
  const common = { balanceMs: MINUTE, retryMs: MINUTE, pollMs: 10 * SECOND, servicesMs: 15 * MINUTE, gateMs: 10 * MINUTE, peerMs: MINUTE, driftMs: 60 * MINUTE };
  // The safe block of both networks is up to half an hour old, and every epoch waits for it.
  const test: Timing = { period: 600n, reviewPeriod: 120n, claimWindow: BigInt(3 * HOUR), headStart: 120n, patience: 12 * HOUR };
  const first: Timing = { period: BigInt(DAY), reviewPeriod: BigInt(12 * HOUR), claimWindow: BigInt(30 * DAY), headStart: 600n, patience: 20 * HOUR };
  return { ...common, soak: { ...test, seconds: SOAK_SECONDS }, canary: appEnv === "production" ? first : { ...test, patience: 2 * HOUR } };
}
