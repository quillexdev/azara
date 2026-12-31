// Tells apart why an RPC did not deliver: it was away, it had too much to do, it doesn't
// accept the question, or a contract made the call fail.
import { BaseError, ResponseBodyTooLargeError, RpcRequestError } from "viem";

type Cause = { status?: unknown; code?: unknown };

function has(error: unknown, test: (cause: Cause) => boolean): boolean {
  return error instanceof BaseError && error.walk((inner) => test(inner as Cause)) !== null;
}

/**
 * Looks for a pattern in what the RPC itself wrote. The message of viem won't do: it repeats the
 * request with its addresses, and adds words of its own, such as "exceeds defined limit".
 */
function says(error: unknown, pattern: RegExp): boolean {
  return error instanceof BaseError && pattern.test(error.details);
}

/** The request came too soon. The same one can work a little later. */
export function isTooBusy(error: unknown): boolean {
  return has(error, ({ status, code }) => status === 429 || code === 429) || says(error, /too many (concurrent )?requests|rate.?limit/i);
}

/** The RPC answered, and it will not do what it was asked to. */
export function isRefusal(error: unknown): boolean {
  return has(error, (cause) => cause instanceof RpcRequestError) && !isTooBusy(error);
}

/** The RPC answered with more than the client reads. */
export function isTooLong(error: unknown): boolean {
  return has(error, (cause) => cause instanceof ResponseBodyTooLargeError);
}

/** The query names more addresses than the RPC takes. Those that Azara uses take ten, a thousand, or more. */
export function hasTooManyAddresses(error: unknown): boolean {
  return !isTooBusy(error) && says(error, /address/i) && says(error, /allowed|maximum|limit|too many|exceed/i);
}

/** The RPC ran the call, and a contract reverted or used up the gas. */
export function isFaultOfContract(error: unknown): boolean {
  return says(error, /revert|out ?of ?gas|gas required exceeds|invalid opcode/i);
}

/** The RPC doesn't take the transaction, because blocks cost more by now than it offers. */
export function isFeeTooLow(error: unknown): boolean {
  return says(error, /less than block base fee|underpriced|fee ?cap|fee ?too ?low/i);
}
