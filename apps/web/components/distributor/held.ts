// What splitters hold, read from the chain, because only the contract knows how much of it still
// waits for the beneficiary. This needs viem, so it loads when somebody comes to the table, and not
// with the page.
import type { Address } from "@azara/protocol";
import { splitterAbi } from "@azara/protocol/abi";
import type { ChainClient } from "@/lib/chain.ts";

export type Held = {
  /** The part of the beneficiary that has been released, but not sent yet. */
  owed: bigint;
  totalReceived: bigint;
  totalShared: bigint;
};

const TRIES = 5;
const PAUSE_MS = 1_000;

/** All of it from the same block, which is the latest one unless `blockNumber` names another. */
export async function readHeld(client: ChainClient, splitters: readonly Address[], blockNumber?: bigint): Promise<ReadonlyMap<Address, Held>> {
  for (let tries = 1; ; tries += 1) {
    try {
      return new Map(await Promise.all(splitters.map(async (address) => [address, await readOne(client, address, blockNumber)] as const)));
    } catch (error) {
      // The block of a receipt can be new to the node that answers next.
      if (blockNumber === undefined || tries === TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    }
  }
}

async function readOne(client: ChainClient, address: Address, blockNumber: bigint | undefined): Promise<Held> {
  const contract = { address, abi: splitterAbi, blockNumber } as const;
  const [owed, totalReceived, totalShared] = await Promise.all([
    client.readContract({ ...contract, functionName: "owed" }),
    client.readContract({ ...contract, functionName: "totalReceived" }),
    client.readContract({ ...contract, functionName: "totalShared" }),
  ]);
  return { owed, totalReceived, totalShared };
}
