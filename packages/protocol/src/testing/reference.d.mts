import type { StandardMerkleTree } from "@openzeppelin/merkle-tree";

export declare class EngineError extends Error {
  code: string;
  constructor(code: string);
}

export declare function run(ledger: string): {
  result: string;
  root: string;
  total: bigint;
  tree: StandardMerkleTree<[bigint, string, bigint, string, bigint]>;
  /** Account, weight and amount of every payout. */
  rows: [string, bigint, bigint][];
};
