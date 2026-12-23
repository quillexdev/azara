// The public policy an issuer commits to by hash. See docs/04 section 1.
import { z } from "zod";
import { AzaraError } from "./errors.ts";
import { keccak256Hex } from "./keccak.ts";
import type { Address, FixedPolicy, Hex, HoldersPolicy, Policy } from "./types.ts";
import { isDecimal, MAX_UINT256, ZERO_ADDRESS } from "./values.ts";

export const MAX_EXCLUDED = 200;
export const MAX_SHARES = 500;

/**
 * The lowest minimum payout that Azara accepts when holders share a pool. Without one, a few
 * coins sent to more accounts than an epoch can pay would stop every payout. With this one,
 * those accounts would need 5% of all tokens for the largest pool, and more for a smaller one.
 * It is less than the network fee of a claim.
 */
export const lowestMinAmount = (maxPool: bigint): bigint => (maxPool + 1_999_999n) / 2_000_000n;

/**
 * The most that one account can get from the largest pool. Under a minimum payout above this,
 * no epoch could ever pay anybody. One holder may have all tokens, so for them it is the pool.
 */
export function largestPayout(policy: Pick<FixedPolicy, "mode" | "shares"> | Pick<HoldersPolicy, "mode">, maxPool: bigint): bigint {
  if (policy.mode === "holders-twab") return maxPool;
  let [largest, all] = [0n, 0n];
  for (const { share } of policy.shares) {
    const part = BigInt(share);
    if (part > largest) largest = part;
    all += part;
  }
  return all === 0n ? 0n : (maxPool * largest) / all;
}

/** Lowercase hex of a fixed length. It is a plain string schema, so OpenAPI can describe it. */
export function hexSchema(bytes: number, message: string): z.ZodType<Hex, Hex> {
  return z.string().regex(new RegExp(`^0x[0-9a-f]{${2 * bytes}}$`), message) as unknown as z.ZodType<Hex, Hex>;
}

export const addressSchema: z.ZodType<Address, Address> = hexSchema(20, "must be a lowercase address");
export const decimalSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,77})$/, "must be a whole number written without leading zeros")
  .refine(isDecimal, "must fit in 256 bits");

const address = addressSchema;
const decimal = decimalSchema;
const realAddress = z
  .string()
  .regex(/^0x[0-9a-f]{40}$/, "must be a lowercase address")
  .refine((value) => value !== ZERO_ADDRESS, "must not be the zero address") as unknown as z.ZodType<Address, Address>;
const positiveDecimal = decimal.refine((value) => value !== "0", "must be above zero");

function isAscending(accounts: readonly string[]): boolean {
  return accounts.every((account, index) => index === 0 || (accounts[index - 1] ?? "") < account);
}

/** The engine adds up all shares in 256 bits, so a larger sum could never pay out. */
function sharesFit(shares: readonly { share: string }[]): boolean {
  if (!shares.every(({ share }) => isDecimal(share))) return true;
  return shares.reduce((sum, { share }) => sum + BigInt(share), 0n) <= MAX_UINT256;
}

const common = {
  version: z.literal("azara-policy-1"),
  chainId: positiveDecimal,
  asset: address,
  periodSeconds: positiveDecimal,
  minPool: decimal,
  minAmount: decimal,
};

export const policySchema = z.discriminatedUnion("mode", [
  z.strictObject({
    ...common,
    mode: z.literal("holders-twab"),
    token: realAddress,
    exclude: z
      .array(address)
      .max(MAX_EXCLUDED)
      .refine(isAscending, "must be sorted and list each address once"),
  }),
  z.strictObject({
    ...common,
    mode: z.literal("fixed-split"),
    shares: z
      .array(z.strictObject({ account: realAddress, share: positiveDecimal }))
      .min(1)
      .max(MAX_SHARES)
      .refine((shares) => isAscending(shares.map(({ account }) => account)), "must be sorted and list each account once")
      .refine(sharesFit, "add up to more than 256 bits can hold"),
  }),
]);

export function parsePolicy(input: unknown): Policy {
  const parsed = policySchema.safeParse(input);
  if (parsed.success) return parsed.data;
  const reasons = parsed.error.issues.map(({ path, message }) => `${path.join(".") || "policy"}: ${message}`);
  throw new AzaraError("POLICY_INVALID", reasons.join("; "), { cause: parsed.error });
}

/**
 * JSON Canonicalization Scheme, RFC 8785. A policy holds only strings, lists and
 * objects, so sorting the keys is the whole difference from JSON.stringify.
 */
function canonicalize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`).join(",")}}`;
  }
  if (typeof value === "string") return JSON.stringify(value);
  throw new AzaraError("POLICY_INVALID", `a policy cannot hold a ${typeof value}`);
}

export function canonicalizePolicy(policy: Policy): string {
  return canonicalize(policy);
}

export function hashPolicy(policy: Policy): Hex {
  return keccak256Hex(new TextEncoder().encode(canonicalizePolicy(policy)));
}
