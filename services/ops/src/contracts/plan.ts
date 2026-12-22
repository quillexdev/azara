// The contracts that the Treasury creates with its very first transactions. Because the
// order never changes, their addresses are known before any of them exists, and nothing has
// to be deployed again once they do. See docs/11 section 6.
import type { AppEnv } from "@azara/chain/config";
import type { Address } from "@azara/protocol";
import { getContractAddress } from "viem";
import type { ContractName } from "./build.ts";

export type PlannedContract = {
  name: ContractName;
  /** The transaction of the Treasury that creates it. */
  nonce: number;
  address: Address;
  /** The name of this transaction in the outbox. */
  purpose: string;
};

/**
 * Staging uses the official WETH. The private chain starts empty and has none, so the
 * rehearsal gets one of its own. Production has nothing but the factory.
 */
const CREATED = {
  production: ["AzaraFactory"],
  staging: ["AzaraFactory", "StagingUSD", "StagingToken"],
  rehearsal: ["AzaraFactory", "StagingUSD", "StagingToken", "RehearsalWETH"],
} as const satisfies Record<AppEnv, readonly ContractName[]>;

export type ContractPlan = readonly [factory: PlannedContract, ...testAssets: PlannedContract[]];

export function planContracts(appEnv: AppEnv, treasury: Address): ContractPlan {
  const place = (name: ContractName, nonce: number): PlannedContract => {
    const address = getContractAddress({ from: treasury, nonce: BigInt(nonce) }).toLowerCase() as Address;
    return { name, nonce, address, purpose: `deploy:${name}:${address}` };
  };
  const [factory, ...testAssets] = CREATED[appEnv];
  return [place(factory, 0), ...testAssets.map((name: ContractName, i) => place(name, i + 1))];
}
