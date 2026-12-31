// The entries of the wizard: what stands in untouched fields, what is wrong with the others, and
// what the contract gets in the end. The limits come from GET /v1/config, so they fit the network.
import { nextPeriod, parseAmount } from "@azara/protocol";
import type { Address, Policy } from "@azara/protocol";
import type { ConfigResponse } from "@azara/protocol/api";
import { z } from "zod";
import { readRecipient, readRole } from "@/lib/address.ts";
import { dateText, durationText } from "@/lib/format.ts";
import { NO_POLICY, policyEntries, readPolicy, suggestPolicy } from "./policy.ts";
import type { PolicyContext, PolicyField, Problems, Reading } from "./policy.ts";

const duration = z.object({ count: z.string(), unit: z.number() });
export type Duration = z.infer<typeof duration>;

/** Null means that nobody has touched the field, so the suggestion counts. */
export const createEntries = z.object({
  asset: z.string().nullable(),
  policy: policyEntries,
  /** As the browser's field for date and time writes it, taken as UTC. */
  start: z.string().nullable(),
  review: duration.nullable(),
  claim: duration.nullable(),
  hasSplitter: z.boolean(),
  sharePercent: z.string(),
  beneficiary: z.string(),
  owner: z.string().nullable(),
  knowsNoWayBack: z.boolean(),
  knowsTheLaw: z.boolean(),
});
export type CreateEntries = z.infer<typeof createEntries>;

export const NO_ENTRIES: CreateEntries = {
  asset: null, policy: NO_POLICY, start: null, review: null, claim: null, hasSplitter: false, sharePercent: "", beneficiary: "",
  owner: null, knowsNoWayBack: false, knowsTheLaw: false,
};

export type CreateField =
  | PolicyField | "asset" | "start" | "review" | "claim" | "sharePercent" | "beneficiary" | "owner" | "knowsNoWayBack" | "knowsTheLaw";

/** The steps with the fields in each of them. Nobody gets past a step with a problem in it. */
export const STEPS = [
  { name: "Payout asset", fields: ["asset"] },
  { name: "Recipients", fields: ["mode", "token", "excluded", "shares"] },
  { name: "Schedule", fields: ["periodSeconds", "start", "minPool", "minAmount", "review", "claim"] },
  { name: "Fixed share", fields: ["sharePercent", "beneficiary"] },
  { name: "Review", fields: ["owner", "knowsNoWayBack", "knowsTheLaw"] },
] as const satisfies readonly { name: string; fields: readonly CreateField[] }[];

export type CreateContext = Omit<PolicyContext, "asset"> & {
  /** Seconds, on the chain. */
  now: number;
  wallet: Address | null;
};

/** Everything that the transaction needs. The contract gets the hash of the policy and never the policy. */
export type Creation = {
  owner: Address;
  asset: Address;
  policy: Policy;
  startAt: number;
  reviewPeriod: number;
  claimWindow: number;
  splitter: { beneficiary: Address; shareBps: number } | null;
};

export const UNITS = [
  { name: "seconds", seconds: 1 }, { name: "minutes", seconds: 60 }, { name: "hours", seconds: 3_600 }, { name: "days", seconds: 86_400 },
] as const;
const DAY = 86_400;
const CONFIRM = "Confirm this to go on.";

// -------------------------------------------------------- suggestions

/** docs/03 section 4. */
const DELAYS: Record<ConfigResponse["env"], { review: number; claim: number }> = {
  production: { review: DAY, claim: 90 * DAY },
  staging: { review: 300, claim: DAY },
  rehearsal: { review: 15, claim: 600 },
};

export function suggestSchedule(periodSeconds: number, { env, limits }: ConfigResponse, now: number) {
  const { review, claim } = DELAYS[env];
  // A daily period can't have a review of a whole day.
  const shorter = review < periodSeconds ? review : Math.max(limits.minReviewPeriod, Math.floor(periodSeconds / 2));
  return { start: toField((Math.floor(now / DAY) + 1) * DAY), review: toDuration(shorter), claim: toDuration(claim) };
}

function toDuration(seconds: number): Duration {
  const unit = UNITS.findLast((candidate) => seconds % candidate.seconds === 0) ?? UNITS[0];
  return { count: String(seconds / unit.seconds), unit: unit.seconds };
}

/** The units that make sense for a duration that can't be shorter than this. */
export function unitsFor(shortest: number) {
  const smallest = UNITS.findLast((unit) => shortest % unit.seconds === 0) ?? UNITS[0];
  return UNITS.filter((unit) => unit.seconds >= smallest.seconds);
}

// -------------------------------------------------------------- times

const toField = (at: number) => new Date(at * 1_000).toISOString().slice(0, 16);

/** The contract measures the start when the transaction arrives. By then, one in the past is some minutes older. */
const ROOM_SECONDS = 600;

/** The first and the last start that the contract still takes some minutes from now. */
const startRange = (now: number, { limits }: ConfigResponse) => ({ first: now - limits.startRange + ROOM_SECONDS, last: now + limits.startRange });

/** The same for the calendar of the browser. */
export function startLimits(now: number, config: ConfigResponse): { min: string; max: string } {
  const { first, last } = startRange(now, config);
  return { min: toField(first), max: toField(last) };
}

/** Unix seconds, or null while the field holds no whole date. */
function fromField(text: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) return null;
  const at = Date.parse(`${text.slice(0, 16)}:00Z`);
  return Number.isNaN(at) ? null : at / 1_000;
}

/**
 * When the first epoch covers its last second, and about when it can be claimed. When whole periods
 * have passed since the start, the first epoch covers all of them.
 */
export function firstEpoch(schedule: { startAt: number; periodSeconds: number; reviewPeriod: number }, now: number): { closes: number; opens: number } {
  const { startAt, periodSeconds, reviewPeriod } = schedule;
  const over = nextPeriod({ nextStart: BigInt(startAt), safeTime: BigInt(now), period: BigInt(periodSeconds) });
  const closes = over === null ? startAt + periodSeconds : Number(over.end);
  return { closes, opens: Math.max(closes, now) + reviewPeriod };
}

export function firstEpochText(schedule: Parameters<typeof firstEpoch>[0], now: number): string {
  const { closes, opens } = firstEpoch(schedule, now);
  return `First epoch closes ${dateText(closes)}, then opens for claims around ${dateText(opens)}.`;
}

// ------------------------------------------------------------ reading

/** What is entered so far, with suggestions where nothing is, and all that is wrong with it. */
export function readCreation(entries: CreateEntries, context: CreateContext): Reading<CreateField, Creation | null> {
  const { config, check, now, wallet } = context;
  const { limits } = config;
  const asset = config.assets.find(({ address }) => address === entries.asset);
  // Everything that counts money waits for the asset.
  if (asset === undefined) return { value: null, problems: { asset: "Choose the asset that recipients will get." } };

  const { value: policy, problems: policyProblems } = readPolicy(entries.policy, { config, asset, check });
  const problems: Problems<CreateField> = { ...policyProblems };
  const { startAt, reviewPeriod, claimWindow, periodSeconds } = readSchedule(entries, { config, asset, check, now });
  const { first, last } = startRange(now, config);

  if (startAt === null) problems.start = "Enter a date and a time.";
  else if (startAt < first || startAt > last) problems.start = `The start can be at most ${durationText(limits.startRange)} away from now, before or after.`;
  if (reviewPeriod === null) problems.review = "Enter a whole number.";
  else if (reviewPeriod < limits.minReviewPeriod || reviewPeriod > limits.maxReviewPeriod) {
    problems.review = `The review period can be ${durationText(limits.minReviewPeriod)} to ${durationText(limits.maxReviewPeriod)}.`;
  } else if (reviewPeriod >= periodSeconds) problems.review = `The review period has to be shorter than the period, which is ${durationText(periodSeconds)}.`;
  if (claimWindow === null) problems.claim = "Enter a whole number.";
  else if (claimWindow < limits.minClaimWindow || claimWindow > limits.maxClaimWindow) {
    problems.claim = `The claim window can be ${durationText(limits.minClaimWindow)} to ${durationText(limits.maxClaimWindow)}.`;
  }

  const shareBps = readPercent(entries.sharePercent);
  const beneficiary = readRecipient(entries.beneficiary);
  if (entries.hasSplitter) {
    if (shareBps === null) problems.sharePercent = "Enter a percentage from 0.01 to 99.99.";
    if (beneficiary.problem !== null) problems.beneficiary = beneficiary.problem;
  }

  const owner = readRole(entries.owner ?? wallet ?? "");
  if (owner.problem !== null) problems.owner = owner.problem;
  if (!entries.knowsNoWayBack) problems.knowsNoWayBack = CONFIRM;
  if (!entries.knowsTheLaw) problems.knowsTheLaw = CONFIRM;

  if (Object.keys(problems).length > 0 || policy === null || owner.address === null || startAt === null || reviewPeriod === null || claimWindow === null) {
    return { value: null, problems };
  }
  const splitter = entries.hasSplitter && beneficiary.address !== null && shareBps !== null ? { beneficiary: beneficiary.address, shareBps } : null;
  return { value: { owner: owner.address, asset: asset.address, policy, startAt, reviewPeriod, claimWindow, splitter }, problems };
}

/** The times that are entered or suggested. Null stands for something that isn't a time. */
export function readSchedule(entries: CreateEntries, context: PolicyContext & { now: number }) {
  const periodSeconds = entries.policy.periodSeconds ?? suggestPolicy(entries.policy, context).periodSeconds;
  const suggested = suggestSchedule(periodSeconds, context.config, context.now);
  return {
    periodSeconds,
    startAt: fromField(entries.start ?? suggested.start),
    reviewPeriod: readDuration(entries.review ?? suggested.review),
    claimWindow: readDuration(entries.claim ?? suggested.claim),
  };
}

function readDuration({ count, unit }: Duration): number | null {
  const typed = count.trim();
  return /^[1-9]\d{0,8}$/.test(typed) ? Number(typed) * unit : null;
}

/** Hundredths of a percent, as the contract counts them. All of the revenue needs no splitter. */
export function readPercent(text: string): number | null {
  try {
    const bps = Number(parseAmount(text.trim().replace(/%$/, "").trim(), 2));
    return bps >= 1 && bps < 10_000 ? bps : null;
  } catch {
    return null; // not a number with two decimal places
  }
}
