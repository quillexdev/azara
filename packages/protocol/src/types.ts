import type { MerkleTree } from "./merkle.ts";

export type Hex = `0x${string}`;

/** An account address. Inside Azara it is always lowercase. */
export type Address = `0x${string}`;

export type Mode = "holders-twab" | "fixed-split";

// ------------------------------------------------------------------- policy

type PolicyCommon = {
  version: "azara-policy-1";
  chainId: string;
  /** The payout asset. The zero address stands for ETH. */
  asset: Address;
  periodSeconds: string;
  minPool: string;
  minAmount: string;
};

export type HoldersPolicy = PolicyCommon & {
  mode: "holders-twab";
  token: Address;
  exclude: Address[];
};

export type FixedPolicy = PolicyCommon & {
  mode: "fixed-split";
  shares: { account: Address; share: string }[];
};

export type Policy = HoldersPolicy | FixedPolicy;

// ------------------------------------------------------------------- ledger

type LedgerCommon = {
  chainId: bigint;
  distributor: Address;
  epochId: bigint;
  policyHash: Hex;
  periodStart: bigint;
  periodEnd: bigint;
  /** First block of the window. */
  startBlock: bigint;
  /** First block after the window. */
  endBlock: bigint;
  pool: bigint;
  minAmount: bigint;
};

export type LedgerHeader = LedgerCommon &
  ({ mode: "holders-twab"; token: Address } | { mode: "fixed-split" });

export type Transfer = {
  block: bigint;
  logIndex: number;
  from: Address;
  to: Address;
  amount: bigint;
};

export type HoldersLedgerInput = LedgerCommon & {
  mode: "holders-twab";
  token: Address;
  /** Exactly the addresses in `policy.exclude`. */
  exclude: readonly Address[];
  /** Balances after every transfer before `startBlock`. */
  opening: readonly { account: Address; balance: bigint }[];
  transfers: readonly Transfer[];
};

export type FixedLedgerInput = LedgerCommon & {
  mode: "fixed-split";
  shares: readonly { account: Address; share: bigint }[];
};

export type LedgerInput = HoldersLedgerInput | FixedLedgerInput;

// ------------------------------------------------------------------- result

export type Payout = {
  account: Address;
  weight: bigint;
  amount: bigint;
  /** Position of this account's leaf in `tree.nodes`. */
  treeIndex: number;
};

export type EpochResult = {
  dataHash: Hex;
  root: Hex;
  weightTotal: bigint;
  total: bigint;
  dust: bigint;
  /** Sorted by account. */
  payouts: Payout[];
  tree: MerkleTree;
};

export type Progress = {
  stage: "parse" | "weights" | "leaves" | "tree";
  done: number;
  of: number;
};
