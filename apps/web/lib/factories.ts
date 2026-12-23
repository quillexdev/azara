// Which contracts are Azara's own. The browser asks the chain, because anybody can write a contract
// that looks like a distributor.
import type { Address } from "@azara/protocol";
import { factoryAbi } from "@azara/protocol/abi";
import { BaseError, ContractFunctionZeroDataError } from "viem";
import type { ChainClient } from "./chain.ts";
import { settings } from "./config.ts";

/** Whether one of Azara's factories has created this contract, the current one or one that it has replaced. */
export async function isDistributor(client: ChainClient, account: Address): Promise<boolean> {
  const factories = [settings.factory, ...settings.olderFactories];
  return (await Promise.all(factories.map((factory) => hasCreated(client, factory, account)))).includes(true);
}

async function hasCreated(client: ChainClient, factory: Address, account: Address): Promise<boolean> {
  try {
    return await client.readContract({ address: factory, abi: factoryAbi, functionName: "isDistributor", args: [account] });
  } catch (error) {
    // The factory has no code yet, so it hasn't created anything.
    if (error instanceof BaseError && error.walk((cause) => cause instanceof ContractFunctionZeroDataError) !== null) return false;
    throw error;
  }
}
