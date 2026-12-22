// Questions to contracts that anybody may have written.
import type { Address, Hex } from "@azara/protocol";
import { multicall3Abi } from "viem";
import type { PublicClient } from "viem";

/** It has this address on every chain. */
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";

export type Question = { to: Address; data: Hex };

/**
 * Asks everything at the same block. An answer is null when the contract refused to give one.
 * This fails only when the RPC does, so an outage never looks like a contract that says no.
 */
export async function ask(client: PublicClient, questions: readonly Question[]): Promise<(Hex | null)[]> {
  const answers = await client.readContract({
    abi: multicall3Abi, address: MULTICALL3, functionName: "aggregate3",
    args: [questions.map(({ to, data }) => ({ target: to, allowFailure: true, callData: data }))],
  });
  return answers.map(({ success, returnData }) => (success ? returnData : null));
}
