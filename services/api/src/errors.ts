// Turns whatever went wrong into one of the answers of docs/07 section 6.
import { AzaraError } from "@azara/protocol";
import type { ErrorResponse, PreflightReason } from "@azara/protocol/api";
import { API_CODES } from "@azara/protocol/errors";
import type { ApiCode } from "@azara/protocol/errors";
import { DrizzleQueryError } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ZodError } from "zod";

/** The longest list of recipients that the rules allow has about 72,000 bytes, and 85,000 with a line for every value. */
export const MAX_BODY_KB = 96;

/** What each code means. A route can put a more exact message in place of the one here. */
export const ERRORS: Record<ApiCode, { status: ContentfulStatusCode; message: string }> = {
  BAD_REQUEST: { status: 400, message: "This request isn't valid." },
  NOT_FOUND: { status: 404, message: "There is nothing at this path." },
  DISTRIBUTOR_NOT_FOUND: { status: 404, message: "Azara's factory didn't create a distributor at this address." },
  EPOCH_NOT_FOUND: { status: 404, message: "This epoch doesn't exist." },
  PAYOUT_NOT_FOUND: { status: 404, message: "This address has no payout in this epoch." },
  LEDGER_NOT_FOUND: { status: 404, message: "Azara has no ledger with this hash." },
  POLICY_INVALID: { status: 422, message: "This policy isn't valid." },
  TOKEN_NOT_ELIGIBLE: { status: 422, message: "This token can't be used to compute shares." },
  SIGNATURE_INVALID: { status: 403, message: "The signature isn't valid." },
  SIGNATURE_EXPIRED: { status: 403, message: "The signature has expired or was already used. Sign again." },
  NOT_OWNER: { status: 403, message: "Only the owner of this distributor can sign this." },
  RETRY_NOT_ALLOWED: { status: 409, message: "This period isn't waiting for its owner to propose it again." },
  RATE_LIMITED: { status: 429, message: "Too many requests. Wait as long as the header Retry-After says." },
  UPSTREAM_UNAVAILABLE: { status: 503, message: "The chain or the database doesn't answer right now. Try again." },
  INTERNAL: { status: 500, message: "Something went wrong on Azara's side." },
};

const REASONS: Record<PreflightReason, string> = {
  NOT_ERC20: "This address isn't an ERC-20 token.",
  CAPACITY: "This token has more transfers than one epoch can hold.",
  BALANCES_DONT_RECONCILE: "This token changes balances without transfer events, so shares can't be computed.",
};

export class TokenNotEligible extends AzaraError {
  readonly reason: PreflightReason;

  constructor(reason: PreflightReason) {
    super("TOKEN_NOT_ELIGIBLE", REASONS[reason]);
    this.reason = reason;
  }
}

export class RateLimited extends AzaraError {
  /** How long to wait before asking again. */
  readonly seconds: number;

  constructor(seconds: number) {
    super("RATE_LIMITED");
    this.seconds = seconds;
  }
}

/** What can be wrong with a body before a route sees it. All of them are BAD_REQUEST. */
export const BODY_ERRORS: Partial<Record<ContentfulStatusCode, string>> = {
  400: "The body isn't valid JSON.",
  413: `The body is larger than ${MAX_BODY_KB} KB.`,
  415: "Send JSON with the header Content-Type: application/json.",
};

export type Explained = Omit<ErrorResponse["error"], "requestId"> & { status: ContentfulStatusCode };

/** The answer to an error. It never repeats the message of an unexpected one, which can hold internals. */
export function explain(error: unknown): Explained {
  if (error instanceof HTTPException) {
    const { status } = error;
    return { status, code: "BAD_REQUEST", message: BODY_ERRORS[status] ?? ERRORS.BAD_REQUEST.message };
  }
  if (error instanceof AzaraError && isApiCode(error.code)) {
    const { code, message } = error;
    return {
      status: ERRORS[code].status,
      code,
      message: message === code ? ERRORS[code].message : message,
      ...(error instanceof TokenNotEligible ? { reason: error.reason } : {}),
    };
  }
  const code = isDatabaseAway(error) ? "UPSTREAM_UNAVAILABLE" : "INTERNAL";
  return { ...ERRORS[code], code };
}

export function isApiCode(code: string): code is ApiCode {
  return (API_CODES as readonly string[]).includes(code);
}

/** Postgres gives every error of its own a severity. Without one, the connection failed. */
function isDatabaseAway(error: unknown): boolean {
  if (!(error instanceof DrizzleQueryError)) return false;
  const { severity, code } = (error.cause ?? {}) as { severity?: unknown; code?: unknown };
  // 08: connection lost, 53: out of resources, 57: shutting down, or too slow.
  return severity === undefined || /^(08|53|57)/.test(String(code));
}

/** For example `limit: must be at most 100`. */
export function listProblems(error: ZodError): string {
  return error.issues.map(({ path, message }) => (path.length === 0 ? message : `${path.join(".")}: ${message}`)).join("; ");
}
