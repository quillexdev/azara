import type { Address } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import type { PublicClient } from "viem";
import type { ApiContext } from "./context.ts";
import { createCache, createLoader } from "./flow.ts";

export type Totals = {
  /** In the contract and part of no epoch. */
  available: bigint;
  /** Set aside for recipients who haven't claimed. */
  reserved: bigint;
};

const KEEP_MS = 5_000;
const AT_ONCE = 50;

/**
 * Reads what a distributor holds, at the newest block. However many visitors there are, at most
 * one request for this is on its way to the chain. A distributor whose asset Azara doesn't know
 * is read alone and apart from the others, because its token can do anything.
 */
export function createTotals({ config, client, strangers }: Pick<ApiContext, "config" | "client" | "strangers">) {
  const recent = createCache<Totals>({ size: 2_000, keepMs: () => KEEP_MS });
  const known = createLoader((addresses: Address[]) => readTotals(client, addresses), AT_ONCE);
  const unknown = createLoader((addresses: Address[]) => readTotals(strangers, addresses), 1);
  return (distributor: Address, asset: Address): Promise<Totals> => {
    const load = config.assets.some(({ address }) => address === asset) ? known : unknown;
    return recent(distributor, () => load(distributor));
  };
}

async function readTotals(client: PublicClient, addresses: readonly Address[]): Promise<Totals[]> {
  const read = (functionName: "available" | "reserved") =>
    client.multicall({ allowFailure: false, contracts: addresses.map((address) => ({ abi: distributorAbi, address, functionName }) as const) });
  const [available, reserved] = await Promise.all([read("available"), read("reserved")]);
  return addresses.map((address, i) => {
    const totals = { available: available[i], reserved: reserved[i] };
    if (totals.available === undefined || totals.reserved === undefined) throw new Error(`the RPC left ${address} out`);
    return { available: totals.available, reserved: totals.reserved };
  });
}
