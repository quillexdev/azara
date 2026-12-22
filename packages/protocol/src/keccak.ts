// Ethereum uses Keccak-256 with the original padding, which is not SHA3-256.
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex as encodeHex, hexToBytes as decodeHex } from "@noble/hashes/utils.js";
import type { Hex } from "./types.ts";

export function keccak256(bytes: Uint8Array): Uint8Array {
  return keccak_256(bytes);
}

export function keccak256Hex(bytes: Uint8Array): Hex {
  return bytesToHex(keccak_256(bytes));
}

export function bytesToHex(bytes: Uint8Array): Hex {
  return `0x${encodeHex(bytes)}`;
}

export function hexToBytes(hex: Hex): Uint8Array {
  return decodeHex(hex.slice(2));
}
