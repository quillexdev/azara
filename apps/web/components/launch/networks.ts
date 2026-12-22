import type { LaunchResponse } from "@azara/protocol/api";

/** One of the two networks of a launch, for somebody who sends ETH there. */
export type Network = {
  name: string;
  chainId: number;
  /** What an amount is called, so that nobody takes one ETH for the other. */
  unit: string;
  /** Null on a private chain, which has neither. */
  explorerUrl: string | null;
  faucetUrl: string | null;
};

export type NetworkName = keyof Pick<LaunchResponse, "testnet" | "mainnet">;
export type Networks = Record<NetworkName, Network>;
