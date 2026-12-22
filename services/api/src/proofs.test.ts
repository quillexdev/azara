import { buildTree, proofAt } from "@azara/protocol";
import type { Hex } from "@azara/protocol";
import { expect, it } from "vitest";
import { siblingsOf } from "./proofs.ts";

it("finds the same nodes as the protocol, in trees of any size", () => {
  for (let size = 1; size <= 33; size++) {
    const tree = buildTree(Array.from({ length: size }, (_, i) => new Uint8Array(32).fill(i + 1)));
    const nodeAt = (index: number): Hex => `0x${Buffer.from(tree.nodes.subarray(index * 32, index * 32 + 32)).toString("hex")}`;
    for (let leaf = size - 1; leaf < 2 * size - 1; leaf++) expect(siblingsOf(leaf).map(nodeAt)).toEqual(proofAt(tree, leaf));
  }
});
