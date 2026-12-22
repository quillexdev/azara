// The public policy an issuer commits to by hash. See docs/04 section 1.
import { z } from "zod";
import { AzaraError } from "./errors.ts";
import { keccak256Hex } from "./keccak.ts";
import { isAddress, isDecimal, MAX_UINT256, ZERO_ADDRESS } from "./ledger.ts";
import type { Address, Hex, Policy } from "./types.ts";

export const MAX_EXCLUDED = 200;
export const MAX_SHARES = 500;

const address = z.custom<Address>(
  (value) => typeof value === "string" && isAddress(value),
  "must be a lowercase address",
);
const realAddress = z.custom<Address>(
  (value) => typeof value === "string" && isAddress(value) && value !== ZERO_ADDRESS,
  "must be a lowercase address other than the zero address",
);
const decimal = z.string().refine(isDecimal, "must be a whole number written without leading zeros");
const positiveDecimal = z
  .string()
  .refine((value) => isDecimal(value) && value !== "0", "must be a whole number above zero");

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

const policySchema = z.discriminatedUnion("mode", [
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
