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

type Question = { distributor: Address; atBlock: bigint };

const KEEP_MS = 5_000;
/** viem puts up to 256 questions of this size into one request, and each distributor takes two. */
const AT_ONCE = 50;

/**
 * Reads what a distributor holds at `atBlock`, the newest block that the indexer knows. A claim moves
 * funds out of the contract and into the database, so read at another block it would be missing, or
 * counted twice. However many visitors there are, at most one request for this is on its way to the
 * chain. A distributor whose asset Azara doesn't know is read alone and apart from the others, because
 * its token can do anything.
 */
export function createTotals({ config, client, strangers }: Pick<ApiContext, "config" | "client" | "strangers">) {
  const recent = createCache<Totals>({ size: 2_000, keepMs: () => KEEP_MS });
  const known = createLoader((questions: Question[]) => readTotals(client, questions), AT_ONCE);
  const unknown = createLoader((questions: Question[]) => readTotals(strangers, questions), 1);
  return (distributor: Address, asset: Address, atBlock: bigint): Promise<Totals> => {
    const load = config.assets.some(({ address }) => address === asset) ? known : unknown;
    return recent(`${distributor}:${atBlock}`, () => load({ distributor, atBlock }));
  };
}

async function readTotals(client: PublicClient, questions: readonly Question[]): Promise<Totals[]> {
  // While a request is on its way, the indexer can have got one block further.
  const byBlock = new Map<bigint, Map<Address, Totals>>();
  for (const [atBlock, same] of Map.groupBy(questions, (question) => question.atBlock)) {
    const addresses = same.map(({ distributor }) => distributor);
    // An RPC only knows the state of the last blocks, and the indexer can be further behind than that.
    byBlock.set(atBlock, await readAt(client, addresses, atBlock).catch(() => readAt(client, addresses)));
  }
  return questions.map(({ distributor, atBlock }) => {
    const totals = byBlock.get(atBlock)?.get(distributor);
    if (totals === undefined) throw new Error(`the RPC left ${distributor} out`);
    return totals;
  });
}

async function readAt(client: PublicClient, addresses: readonly Address[], blockNumber?: bigint): Promise<Map<Address, Totals>> {
  // A proposal moves funds from one amount to the other, so both have to come from the same block.
  const amounts = await client.multicall({
    allowFailure: false,
    ...(blockNumber === undefined ? {} : { blockNumber }),
    contracts: addresses.flatMap((address) => (["available", "reserved"] as const).map((functionName) => ({ abi: distributorAbi, address, functionName }))),
  });
  return new Map(addresses.flatMap((address, i) => {
    const [available, reserved] = amounts.slice(2 * i);
    return available === undefined || reserved === undefined ? [] : [[address, { available, reserved }] as const];
  }));
}
