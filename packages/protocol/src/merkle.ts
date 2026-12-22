// The same tree as StandardMerkleTree in @openzeppelin/merkle-tree 1.0.8,
// stored in one byte array so that large epochs stay fast in a browser.
import { AzaraError } from "./errors.ts";
import { bytesToHex, hexToBytes, keccak256 } from "./keccak.ts";
import type { Address, Hex } from "./types.ts";

const HASH = 32;

export type MerkleTree = {
  root: Hex;
  /** Every node, 32 bytes each. The root is first and the leaves are last. */
  nodes: Uint8Array;
  /** Position in `nodes` of each leaf, in the order the leaves were given. */
  treeIndexes: Uint32Array;
  /** Position in `nodes` by account. Empty unless `computeEpoch` built the tree. */
  accounts: ReadonlyMap<Address, number>;
};

function compareHashes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < HASH; i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function hashPair(a: Uint8Array, b: Uint8Array): Uint8Array {
  const pair = new Uint8Array(2 * HASH);
  const inOrder = compareHashes(a, b) <= 0;
  pair.set(inOrder ? a : b, 0);
  pair.set(inOrder ? b : a, HASH);
  return keccak256(pair);
}

function nodeAt(nodes: Uint8Array, index: number): Uint8Array {
  return nodes.subarray(index * HASH, (index + 1) * HASH);
}

/** Builds the tree. The leaves may be given in any order. */
export function buildTree(
  leaves: readonly Uint8Array[],
  onProgress?: (done: number, of: number) => void,
): MerkleTree {
  const count = leaves.length;
  if (count === 0) throw new AzaraError("NO_RECIPIENTS");
  if (leaves.some((leaf) => leaf.length !== HASH)) throw new AzaraError("BAD_HASH");

  const size = 2 * count - 1;
  const nodes = new Uint8Array(size * HASH);
  const treeIndexes = new Uint32Array(count);
  leaves
    .map((hash, given) => ({ hash, given }))
    .sort((a, b) => compareHashes(a.hash, b.hash))
    .forEach(({ hash, given }, rank) => {
      const index = size - 1 - rank;
      nodes.set(hash, index * HASH);
      treeIndexes[given] = index;
    });

  for (let i = count - 2; i >= 0; i--) {
    nodes.set(hashPair(nodeAt(nodes, 2 * i + 1), nodeAt(nodes, 2 * i + 2)), i * HASH);
    if (i % 8192 === 0) onProgress?.(count - 1 - i, count - 1);
  }
  return { root: bytesToHex(nodeAt(nodes, 0)), nodes, treeIndexes, accounts: new Map() };
}

/** The proof for the node at `treeIndex`, from its sibling up to the root. */
export function proofAt(tree: MerkleTree, treeIndex: number): Hex[] {
  const proof: Hex[] = [];
  for (let at = treeIndex; at > 0; at = (at - 1) >> 1) {
    const sibling = at % 2 === 1 ? at + 1 : at - 1;
    proof.push(bytesToHex(nodeAt(tree.nodes, sibling)));
  }
  return proof;
}

export function proofFor(tree: MerkleTree, account: Address): Hex[] {
  const treeIndex = tree.accounts.get(account);
  if (treeIndex === undefined) {
    throw new AzaraError("NOT_A_RECIPIENT", `${account} is not in this tree`);
  }
  return proofAt(tree, treeIndex);
}

export function verifyProof(root: Hex, leaf: Hex, proof: readonly Hex[]): boolean {
  let node = hexToBytes(leaf);
  for (const sibling of proof) node = hashPair(node, hexToBytes(sibling));
  return bytesToHex(node) === root;
}
