import { SimpleMerkleTree } from "@openzeppelin/merkle-tree";
import { describe, expect, test } from "vitest";
import { AzaraError } from "./errors.ts";
import { bytesToHex, hexToBytes, keccak256Hex } from "./keccak.ts";
import { encodeLeaf, hashLeaf, leafHasher } from "./leaf.ts";
import { buildTree, proofAt, proofFor, verifyProof } from "./merkle.ts";
import { loadVectors, Random } from "./testing/index.ts";
import type { Address } from "./types.ts";

const { keccak, encodedLeaf } = loadVectors();
const FIRST_LEAF = {
  chainId: 46630n,
  distributor: "0x00000000000000000000000000000000000d1577" as Address,
  epochId: 1n,
  account: "0x1111111111111111111111111111111111111111" as Address,
  amount: 375000000000000000n,
};

test.each(keccak)("hashes $text.length bytes", ({ text, hash }) => {
  expect(keccak256Hex(new TextEncoder().encode(text))).toBe(hash);
});

describe("leaves", () => {
  test("encode exactly like abi.encode", () => {
    expect(bytesToHex(encodeLeaf(FIRST_LEAF))).toBe(encodedLeaf);
  });

  test("hash the same one by one and in bulk", () => {
    const hash = leafHasher(FIRST_LEAF);
    const other: Address = "0xffffffffffffffffffffffffffffffffffffffff";
    // The bulk hasher reuses its buffer, so an earlier account must leave no trace.
    expect(bytesToHex(hash(other, (1n << 256n) - 1n))).toBe(
      hashLeaf({ ...FIRST_LEAF, account: other, amount: (1n << 256n) - 1n }),
    );
    expect(bytesToHex(hash(FIRST_LEAF.account, FIRST_LEAF.amount))).toBe(hashLeaf(FIRST_LEAF));
  });
});

describe("tree", () => {
  test("matches @openzeppelin/merkle-tree for every small size", () => {
    const random = new Random(7);
    for (let size = 1; size <= 70; size++) {
      const leaves = Array.from({ length: size }, () => random.hex(32));
      const official = SimpleMerkleTree.of(leaves);
      const tree = buildTree(leaves.map(hexToBytes));
      expect(tree.root).toBe(official.root);
      leaves.forEach((leaf, i) => {
        const proof = proofAt(tree, tree.treeIndexes[i] ?? -1);
        expect(proof).toEqual(official.getProof(i));
        expect(verifyProof(tree.root, leaf, proof)).toBe(true);
      });
    }
  });

  test("rejects a proof for another leaf, another root or in another order", () => {
    const random = new Random(8);
    const leaves = Array.from({ length: 9 }, () => random.hex(32));
    const tree = buildTree(leaves.map(hexToBytes));
    const [first = "0x", second = "0x"] = leaves;
    const proof = proofAt(tree, tree.treeIndexes[0] ?? -1);
    expect(verifyProof(tree.root, first, proof)).toBe(true);
    expect(verifyProof(tree.root, second, proof)).toBe(false);
    expect(verifyProof(random.hex(32), first, proof)).toBe(false);
    expect(verifyProof(tree.root, first, [...proof].reverse())).toBe(false);
    expect(verifyProof(tree.root, first, proof.slice(1))).toBe(false);
  });

  test("rejects an empty tree and leaves of the wrong size", () => {
    expect(() => buildTree([])).toThrow(new AzaraError("NO_RECIPIENTS"));
    expect(() => buildTree([new Uint8Array(31)])).toThrow(new AzaraError("BAD_HASH"));
  });

  test("names the account that has no proof", () => {
    const tree = buildTree([new Uint8Array(32)]);
    expect(() => proofFor(tree, FIRST_LEAF.account)).toThrow(/is not in this tree/);
  });
});
