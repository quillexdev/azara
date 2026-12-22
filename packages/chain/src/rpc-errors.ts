// Tells apart why an RPC did not deliver: it was away, it had too much to do, it doesn't
// accept the question, or a contract made the call fail.
import { BaseError, RpcRequestError } from "viem";

type Cause = { status?: unknown; code?: unknown; message?: unknown };

function has(error: unknown, test: (cause: Cause) => boolean): boolean {
  return error instanceof BaseError && error.walk((inner) => test(inner as Cause)) !== null;
}

/** The request came too soon. The same one can work a little later. */
export function isTooBusy(error: unknown): boolean {
  return has(error, ({ status, code, message }) =>
    status === 429 || code === 429 || /too many (concurrent )?requests|rate.?limit/i.test(String(message)));
}

/** The RPC answered, and it will not do what it was asked to. */
export function isRefusal(error: unknown): boolean {
  return has(error, (cause) => cause instanceof RpcRequestError) && !isTooBusy(error);
}

/** The query names more addresses than the RPC takes. Those that Azara uses take ten, a thousand, or more. */
export function hasTooManyAddresses(error: unknown): boolean {
  return has(error, ({ message }) => /address/i.test(String(message)) && /allowed|maximum|limit|too many|exceed/i.test(String(message)));
}

/** The RPC ran the call, and a contract reverted or used up the gas. */
export function isFaultOfContract(error: unknown): boolean {
  return has(error, ({ message }) => /revert|out ?of ?gas|gas required exceeds|invalid opcode/i.test(String(message)));
}
