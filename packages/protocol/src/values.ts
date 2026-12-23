// The plain values that everything else is made of. Every page of the website loads this file, so it
// must not lead to the engine, the ledger or a hash function.
import type { Address } from "./types.ts";

export const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
export const MAX_UINT256 = (1n << 256n) - 1n;

const DECIMAL = /^(0|[1-9][0-9]{0,77})$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;

export function isDecimal(text: string): boolean {
  return DECIMAL.test(text) && BigInt(text) <= MAX_UINT256;
}

export function isAddress(text: string): text is Address {
  return ADDRESS.test(text);
}
