// How the payout asset moves, whether it is ETH or a token. This needs viem, so it loads when
// somebody is about to send something.
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { erc20Abi } from "viem";
import type { ChainClient } from "@/lib/chain.ts";

export async function balanceOf(client: ChainClient, asset: Address, account: Address): Promise<bigint> {
  if (asset === ZERO_ADDRESS) return await client.getBalance({ address: account });
  return await client.readContract({ address: asset, abi: erc20Abi, functionName: "balanceOf", args: [account] });
}

export function transferOf(asset: Address, to: Address, amount: bigint) {
  return asset === ZERO_ADDRESS
    ? { to, value: amount }
    : ({ to: asset, abi: erc20Abi, functionName: "transfer", args: [to, amount] } as const);
}
