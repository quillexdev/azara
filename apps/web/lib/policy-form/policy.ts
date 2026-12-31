// From what somebody has typed to the rules of a distributor. The wizard and `Schedule new rules`
// share this, so both refuse the same things with the same words.
import { largestPayout, lowestMinAmount, MAX_EXCLUDED, MAX_SHARES, MAX_UINT256, parsePolicy, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Policy } from "@azara/protocol";
import type { Asset, ConfigResponse, PreflightResponse, Recipients } from "@azara/protocol/api";
import { z } from "zod";
import { readAddress, withChecksum } from "@/lib/address.ts";
import { readAmount } from "@/lib/amount.ts";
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
  const minPool = readAmount(entries.minPool ?? suggested.minPool, asset.decimals);
  const minAmount = readAmount(entries.minAmount ?? suggested.minAmount, asset.decimals);
  const periodSeconds = entries.periodSeconds ?? suggested.periodSeconds;
  const largest = BigInt(asset.maxPool);

  if (minPool.problem !== null) problems.minPool = minPool.problem;
  else if (minPool.amount > largest) problems.minPool = `One epoch pays out at most ${inWords(largest, asset)}, so a larger minimum would never be reached.`;
  if (minAmount.problem !== null) problems.minAmount = minAmount.problem;
  if (!config.periods.includes(periodSeconds)) problems.periodSeconds = "Choose a period from the list.";
  if (entries.mode === null) return { value: null, problems: { ...problems, mode: "Choose who gets paid." } };
  const checkMost = (most: bigint) => {
    if (minAmount.amount !== null && minAmount.amount > most) problems.minAmount = `Nobody can get more than ${inWords(most, asset)} from one epoch, so nobody would ever be paid.`;
  };
  const common = {
    version: "azara-policy-1", chainId: String(config.chainId), asset: asset.address,
    periodSeconds: String(periodSeconds), minPool: String(minPool.amount), minAmount: String(minAmount.amount),
  } as const;

  if (entries.mode === "fixed-split") {
    const { shares, problem } = readRecipients(entries.shares, config.limits.maxShares);
    if (problem !== null) problems.shares = problem;
    else checkMost(largestPayout({ mode: "fixed-split", shares }, largest));
    return finish({ ...common, mode: "fixed-split", shares }, problems);
  }

  checkMost(largestPayout({ mode: "holders-twab" }, largest));
  const lowest = lowestMinAmount(largest);
  if (minAmount.amount !== null && minAmount.amount < lowest) problems.minAmount = `Token holders need a minimum payout of at least ${inWords(lowest, asset)}.`;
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
  return { address: token, problem: check === null ? "This token has to be checked before you can go on." : null };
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

/**
 * The entries behind rules that already exist, to start from when somebody changes them. What is
 * excluded goes to its place in the form: the list of contracts, or the field below it.
 */
export function entriesOf(policy: Policy, asset: Asset, check: PreflightResponse | null): PolicyEntries {
  const common = {
    ...NO_POLICY, periodSeconds: Number(policy.periodSeconds),
    minPool: plain(BigInt(policy.minPool), asset), minAmount: plain(BigInt(policy.minAmount), asset),
  };
  if (policy.mode === "fixed-split") {
    return { ...common, mode: policy.mode, shares: policy.shares.map(({ account, share }) => `${withChecksum(account)}, ${share}`).join("\n") };
  }
  const listed = new Set(check?.contracts.map((contract) => contract.address));
  return {
    ...common, mode: policy.mode, token: withChecksum(policy.token), picked: policy.exclude.filter((account) => listed.has(account)),
    excluded: policy.exclude.filter((account) => !listed.has(account)).map(withChecksum).join("\n"),
  };
}

/** Whom rules pay that the API hasn't seen yet, for the components that put them into words. */
export function recipientsOf(policy: Policy, check: PreflightResponse | null): Recipients {
  if (policy.mode === "fixed-split") return { kind: "fixed", count: policy.shares.length };
  const token = check?.token ?? null;
  return token === null ? { kind: "unknown" } : { kind: "holders", token };
}

/** How many transfers a period of this length would have. Undefined while nobody knows. */
export function projectionOf(check: PreflightResponse | null, periodSeconds: number) {
  return check?.projections.find((projection) => projection.periodSeconds === periodSeconds);
}

const inWords = (amount: bigint, { symbol, decimals }: Asset) => `${amountText(amount, decimals).exact} ${symbol}`;
/** As it is typed: without the commas that make a large number easier to read. */
const plain = (amount: bigint, { decimals }: Asset) => amountText(amount, decimals).exact.replaceAll(",", "");
