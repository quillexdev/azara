/**
 * Every engine error with the exit code its process returns. The names and
 * numbers come from docs/04 section 8 and are the same in both engines.
 */
export const ENGINE_EXIT_CODES = {
  BAD_ENCODING: 2,
  BAD_HEADER: 2,
  BAD_VERSION: 2,
  BAD_MODE: 2,
  BAD_WINDOW: 2,
  BAD_NUMBER: 2,
  BAD_ADDRESS: 2,
  BAD_HASH: 2,
  BAD_LINE: 2,
  BAD_ORDER: 2,
  BAD_END: 2,
  ZERO_POOL: 2,
  NEGATIVE_BALANCE: 3,
  OVERFLOW: 3,
  NO_RECIPIENTS: 4,
} as const;

export type EngineErrorCode = keyof typeof ENGINE_EXIT_CODES;

/** Reasons to hold an epoch back until something changes. See docs/06 section 5. */
export const HOLD_CODES = [
  "POLICY_UNKNOWN",
  "POLICY_MISMATCH",
  "CAPACITY_EXCEEDED",
  "RECONCILIATION_FAILED",
  "CANCELLED_BY_ISSUER",
  "ATTESTER_REJECTED",
] as const;

export type HoldCode = (typeof HOLD_CODES)[number];

/** The codes an API response may carry. See docs/07 section 6. */
export const API_CODES = [
  "BAD_REQUEST",
  "NOT_FOUND",
  "DISTRIBUTOR_NOT_FOUND",
  "EPOCH_NOT_FOUND",
  "PAYOUT_NOT_FOUND",
  "LEDGER_NOT_FOUND",
  "POLICY_INVALID",
  "TOKEN_NOT_ELIGIBLE",
  "SIGNATURE_INVALID",
  "SIGNATURE_EXPIRED",
  "NOT_OWNER",
  "RETRY_NOT_ALLOWED",
  "RATE_LIMITED",
  "UPSTREAM_UNAVAILABLE",
  "INTERNAL",
] as const;

export type ApiCode = (typeof API_CODES)[number];

/** The one list of domain error codes used across Azara. */
export type ErrorCode =
  | EngineErrorCode
  | HoldCode
  | ApiCode
  | "AMOUNT_INVALID"
  | "BLOCK_NOT_FOUND"
  | "NOT_A_RECIPIENT";

export class AzaraError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message?: string, options?: ErrorOptions) {
    super(message ?? code, options);
    this.name = "AzaraError";
    this.code = code;
  }
}

export function isEngineErrorCode(code: string): code is EngineErrorCode {
  return Object.hasOwn(ENGINE_EXIT_CODES, code);
}
