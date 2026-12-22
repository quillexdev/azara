// A leaf is keccak256(keccak256(abi.encode(chainId, distributor, epochId,
// account, amount))). See docs/04 section 7.
import { bytesToHex, hexToBytes, keccak256 } from "./keccak.ts";
import type { Address, Hex } from "./types.ts";

const WORD = 32;
const WORDS = 5;

export type LeafFields = {
  chainId: bigint;
  distributor: Address;
  epochId: bigint;
  account: Address;
  amount: bigint;
};

function writeUint(view: DataView, word: number, value: bigint): void {
  let rest = value;
  for (let part = 3; part >= 0; part--) {
    view.setBigUint64(word * WORD + part * 8, BigInt.asUintN(64, rest));
    rest >>= 64n;
  }
}

function writeAddress(bytes: Uint8Array, word: number, address: Address): void {
  bytes.set(hexToBytes(address), word * WORD + 12);
}

/** The 160 bytes of abi.encode(uint256, address, uint256, address, uint256). */
export function encodeLeaf(fields: LeafFields): Uint8Array {
  const bytes = new Uint8Array(WORDS * WORD);
  const view = new DataView(bytes.buffer);
  writeUint(view, 0, fields.chainId);
  writeAddress(bytes, 1, fields.distributor);
  writeUint(view, 2, fields.epochId);
  writeAddress(bytes, 3, fields.account);
  writeUint(view, 4, fields.amount);
  return bytes;
}

export function hashLeaf(fields: LeafFields): Hex {
  return bytesToHex(keccak256(keccak256(encodeLeaf(fields))));
}

/** Hashes the leaves of one epoch without encoding its shared words again. */
export function leafHasher(
  epoch: Pick<LeafFields, "chainId" | "distributor" | "epochId">,
): (account: Address, amount: bigint) => Uint8Array {
  const bytes = encodeLeaf({ ...epoch, account: "0x0000000000000000000000000000000000000000", amount: 0n });
  const view = new DataView(bytes.buffer);
  return (account, amount) => {
    writeAddress(bytes, 3, account);
    writeUint(view, 4, amount);
    return keccak256(keccak256(bytes));
  };
}
