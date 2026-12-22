// From what somebody has typed to the rules of a distributor. The wizard and `Schedule new rules`
// share this, so both refuse the same things with the same words.
import { AzaraError, lowestMinAmount, MAX_EXCLUDED, MAX_SHARES, MAX_UINT256, parseAmount, parsePolicy, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Policy } from "@azara/protocol";
import type { Asset, ConfigResponse, PreflightResponse } from "@azara/protocol/api";
import { z } from "zod";
import { readAddress } from "@/lib/address.ts";
import { PREFLIGHT_TEXT } from "@/lib/errors.ts";
import { amountText, countOf, countText, durationText } from "@/lib/format.ts";
import { lineText, readAddresses, readShares } from "./lines.ts";
import type { LineProblem } from "./lines.ts";

const address = z.custom<Address>((value) => typeof value === "string" && /^0x[0-9a-f]{40}$/.test(value));

/** Null means that nobody has touched the field, so the suggestion counts. */
export const policyEntries = z.object({
  mode: z.enum(["holders-twab", "fixed-split"]).nullable(),
  token: z.string(),
  /** Picked from the list of contracts that hold the token. Null until somebody changes the suggestion. */
  picked: z.array(address).nullable(),
  /** More addresses that get nothing, one per line. */
  excluded: z.string(),
  /** One `address, share` per line. */
  shares: z.string(),
  periodSeconds: z.number().nullable(),
  minPool: z.string().nullable(),
  minAmount: z.string().nullable(),
});
export type PolicyEntries = z.infer<typeof policyEntries>;

export const NO_POLICY: PolicyEntries = {
  mode: null, token: "", picked: null, excluded: "", shares: "", periodSeconds: null, minPool: null, minAmount: null,
};

export type PolicyField = "mode" | "token" | "excluded" | "shares" | "periodSeconds" | "minPool" | "minAmount";
export type Problems<Field extends string> = Partial<Record<Field, string>>;

export type PolicyContext = {
  config: ConfigResponse;
  asset: ConfigResponse["assets"][number];
  /** What the API found out about the token in the field. Null while it doesn't know. */
  check: PreflightResponse | null;
};

const WEEK = 7 * 86_400;
/** A pool this many times smaller than the largest one is suggested as the minimum: 0.01 ETH, 25 USDG. */
const POOL_STEPS = 200n;

/** What stands in the fields that nobody has touched. */
export function suggestPolicy({ mode }: Pick<PolicyEntries, "mode">, { config, asset, check }: PolicyContext) {
  const hasHolders = mode === "holders-twab";
  const usable = config.periods.filter((seconds) => !hasHolders || projectionOf(check, seconds)?.fits !== false);
  return {
    periodSeconds: usable.includes(WEEK) ? WEEK : (usable.at(-1) ?? config.periods.at(-1) ?? WEEK),
    minPool: plain(BigInt(asset.maxPool) / POOL_STEPS, asset),
    minAmount: hasHolders ? plain(lowestMinAmount(BigInt(asset.maxPool)), asset) : "0",
    picked: check?.contracts.filter(({ isBurn }) => isBurn).map((contract) => contract.address) ?? [],
  };
}

export type Reading<Field extends string, Value> = { value: Value; problems: Problems<Field> };

/** The policy, or null together with what is wrong, field by field. */
export function readPolicy(entries: PolicyEntries, context: PolicyContext): Reading<PolicyField, Policy | null> {
  const { config, asset, check } = context;
  const suggested = suggestPolicy(entries, context);
  const problems: Problems<PolicyField> = {};
  const minPool = readAmount(entries.minPool ?? suggested.minPool, asset);
  const minAmount = readAmount(entries.minAmount ?? suggested.minAmount, asset);
  const periodSeconds = entries.periodSeconds ?? suggested.periodSeconds;
  const largest = BigInt(asset.maxPool);

  if (typeof minPool === "string") problems.minPool = minPool;
  else if (minPool > largest) problems.minPool = `One epoch pays out at most ${inWords(largest, asset)}, so a larger minimum would never be reached.`;
  if (typeof minAmount === "string") problems.minAmount = minAmount;
  if (!config.periods.includes(periodSeconds)) problems.periodSeconds = "Choose a period from the list.";
  if (entries.mode === null) return { value: null, problems: { ...problems, mode: "Choose who gets paid." } };
  const common = {
    version: "azara-policy-1", chainId: String(config.chainId), asset: asset.address,
    periodSeconds: String(periodSeconds), minPool: String(minPool), minAmount: String(minAmount),
  } as const;

  if (entries.mode === "fixed-split") {
    const { shares, problem } = readRecipients(entries.shares, config.limits.maxShares);
    if (problem !== null) problems.shares = problem;
    return finish({ ...common, mode: "fixed-split", shares }, problems);
  }

  const lowest = lowestMinAmount(largest);
  if (typeof minAmount === "bigint" && minAmount < lowest) problems.minAmount = `Token holders need a minimum payout of at least ${inWords(lowest, asset)}.`;
  const token = readToken(entries.token, check);
  if (token.problem !== null) problems.token = token.problem;
  const projection = projectionOf(check, periodSeconds);
  if (projection?.fits === false) {
    problems.periodSeconds = `${check?.token?.symbol ?? "This token"} has about ${countText(projection.transfers)} transfers in ${durationText(periodSeconds)}, more than one epoch can hold. Choose a shorter period.`;
  }
  const { exclude, problem } = readExcluded(entries, suggested.picked, config.limits.maxExcluded);
  if (problem !== null) problems.excluded = problem;
  return finish({ ...common, mode: "holders-twab", token: token.address, exclude }, problems);
}

function finish(policy: unknown, problems: Problems<PolicyField>): Reading<PolicyField, Policy | null> {
  return { value: Object.keys(problems).length > 0 ? null : parsePolicy(policy), problems };
}

function readToken(text: string, check: PreflightResponse | null): { address: Address; problem: string | null } {
  const { address: token, problem } = readAddress(text);
  if (token === null) return { address: ZERO_ADDRESS, problem: text.trim() === "" ? "Enter the address of the token." : problem };
  if (token === ZERO_ADDRESS) return { address: token, problem: PREFLIGHT_TEXT.NOT_ERC20 };
  const [reason] = check?.reasons ?? [];
  if (reason !== undefined) return { address: token, problem: PREFLIGHT_TEXT[reason] };
  return { address: token, problem: check === null ? "Wait until this token has been checked." : null };
}

/** The recipients of a fixed list in the order of a policy. `problem` stands for the whole field. */
export function readRecipients(text: string, most = MAX_SHARES) {
  const { shares, problems } = readShares(text);
  const sum = shares.reduce((total, { share }) => total + BigInt(share), 0n);
  const problem = (): string | null => {
    if (problems.length > 0) return linesProblem(problems);
    if (shares.length === 0) return "Enter at least one recipient.";
    if (shares.length > most) return `The list has ${countText(shares.length)} recipients. It can have at most ${countText(most)}.`;
    return sum > MAX_UINT256 ? "The shares add up to too much. Use smaller numbers." : null;
  };
  return { shares: shares.sort((a, b) => (a.account < b.account ? -1 : 1)), sum, problems, problem: problem() };
}

function readExcluded({ picked, excluded }: PolicyEntries, suggested: readonly Address[], most = MAX_EXCLUDED) {
  const { addresses, problems } = readAddresses(excluded);
  const exclude = [...new Set([...(picked ?? suggested), ...addresses])].sort();
  const problem = problems.length > 0
    ? linesProblem(problems)
    : exclude.length > most ? `${countText(exclude.length)} addresses are excluded. At most ${countText(most)} can be.` : null;
  return { exclude, problem };
}

/** One line is named in the field. With more of them, the list below it names each one. */
function linesProblem(problems: readonly LineProblem[]): string {
  const [first, ...others] = problems;
  if (first === undefined) return "";
  return others.length === 0 ? lineText(first) : `${countOf(problems.length, "line needs", "lines need")} attention.`;
}

/** The amount, or what is wrong with it. */
function readAmount(text: string, { decimals }: Asset): bigint | string {
  try {
    return parseAmount(text.trim(), decimals);
  } catch (error) {
    if (!(error instanceof AzaraError)) throw error;
    return `${error.message.slice(0, 1).toUpperCase()}${error.message.slice(1)}.`;
  }
}

/** How many transfers a period of this length would have. Undefined while nobody knows. */
export function projectionOf(check: PreflightResponse | null, periodSeconds: number) {
  return check?.projections.find((projection) => projection.periodSeconds === periodSeconds);
}

const inWords = (amount: bigint, { symbol, decimals }: Asset) => `${amountText(amount, decimals).exact} ${symbol}`;
/** As it is typed: without the commas that make a large number easier to read. */
const plain = (amount: bigint, { decimals }: Asset) => amountText(amount, decimals).exact.replaceAll(",", "");
