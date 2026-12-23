// Questions to contracts that anybody may have written.
import type { Address, Hex } from "@azara/protocol";
import { decodeFunctionResult, encodeFunctionData, multicall3Abi } from "viem";
import type { PublicClient } from "viem";
import { isFaultOfContract } from "./rpc-errors.ts";

/** It has this address on every chain. */
const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";

export type Question = { to: Address; data: Hex };

/**
 * Asks everything in one request. An answer is null when the contract refused to give one.
 * This fails only when the RPC does, so an outage never looks like a contract that says no.
 */
export async function ask(client: PublicClient, questions: readonly Question[]): Promise<(Hex | null)[]> {
  if (questions.length === 0) return [];
  try {
    return await askTogether(client, questions);
  } catch (error) {
    if (!isFaultOfContract(error)) throw error;
    if (questions.length === 1) return [null];
    // One contract can use up the gas of all. In halves, the others get their answers.
    const middle = Math.ceil(questions.length / 2);
    const first = await ask(client, questions.slice(0, middle));
    return [...first, ...(await ask(client, questions.slice(middle)))];
  }
}

/** The same in exactly one request, so that every answer is about the same block. It fails as well when a contract uses up the gas. */
export async function askTogether(client: PublicClient, questions: readonly Question[], blockNumber?: bigint): Promise<(Hex | null)[]> {
  // Not with `readContract`, which takes every internal error of an RPC for a revert.
  const { data = "0x" } = await client.call({
    to: MULTICALL3,
    data: encodeFunctionData({
      abi: multicall3Abi, functionName: "aggregate3",
      args: [questions.map(({ to, data: callData }) => ({ target: to, allowFailure: true, callData }))],
    }),
    ...(blockNumber === undefined ? {} : { blockNumber }),
  });
  const answers = decodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", data });
  return answers.map(({ success, returnData }) => (success ? returnData : null));
}
