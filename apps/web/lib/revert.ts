// Finds out which contract error stopped a call. This needs viem, so only code that is loaded for
// a wallet may import it. The words for each error are in lib/errors.ts.
import { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import { BaseError, decodeErrorResult } from "viem";
import type { Hex } from "viem";

const errors = [...distributorAbi, ...factoryAbi, ...splitterAbi].filter((item) => item.type === "error");

export type Revert = {
  /** Null when the contract gave no reason, or one that isn't in the ABI. */
  name: string | null;
};

/** Null when the call never got as far as the contract, for example because the network is down. */
export function findRevert(error: unknown): Revert | null {
  if (!(error instanceof BaseError)) return null;
  const data = revertData(error);
  if (data !== null) return { name: revertName(data) };
  const isRevert = error.walk((cause) => /\brevert/i.test(String((cause as Error | null)?.message))) !== null;
  return isRevert ? { name: null } : null;
}

/** Nodes put the bytes in `data`, or one level deeper in `data.data`. */
function revertData(error: BaseError): Hex | null {
  const cause = error.walk((inner) => (inner as { data?: unknown } | null)?.data !== undefined);
  const found = (cause as { data?: unknown } | null)?.data;
  const data = typeof found === "object" ? (found as { data?: unknown } | null)?.data : found;
  return typeof data === "string" && /^0x[0-9a-f]{8,}$/i.test(data) ? (data as Hex) : null;
}

/** Null for bytes that belong to no error in the ABIs. */
export function revertName(data: Hex): string | null {
  try {
    return decodeErrorResult({ abi: errors, data }).errorName;
  } catch {
    return null;
  }
}
