import type { Address } from "@azara/protocol";
import { erc20Abi, hexToString } from "viem";
import type { Hex, PublicClient } from "viem";

export type TokenInfo = { address: Address; symbol: string; name: string; decimals: number };

const MAX_TEXT = 40;

/** Control characters and marks that change the reading direction can disguise a name. */
export function cleanText(text: string, maxLength: number): string {
  return Array.from(text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/gu, "").replace(/\s+/g, " ").trim())
    .slice(0, maxLength)
    .join("");
}

/** Reads `symbol` or `name`. Some old tokens return 32 bytes instead of a string. */
async function readText(client: PublicClient, address: Address, field: "symbol" | "name"): Promise<string> {
  const asString = await client.readContract({ abi: erc20Abi, address, functionName: field }).catch(() => null);
  if (asString !== null) return cleanText(asString, MAX_TEXT);
  const abi = [{ type: "function", name: field, stateMutability: "view", inputs: [], outputs: [{ type: "bytes32" }] }] as const;
  const asBytes: Hex | null = await client.readContract({ abi, address, functionName: field }).catch(() => null);
  return asBytes === null ? "" : cleanText(hexToString(asBytes, { size: 32 }), MAX_TEXT);
}

/** What a token says about itself, or null when the address isn't an ERC-20 token. */
export async function readToken(client: PublicClient, address: Address): Promise<TokenInfo | null> {
  if ((await client.getCode({ address })) === undefined) return null;
  const read = { abi: erc20Abi, address } as const;
  const [supply, balance, decimals, symbol, name] = await Promise.all([
    client.readContract({ ...read, functionName: "totalSupply" }).catch(() => null),
    client.readContract({ ...read, functionName: "balanceOf", args: [address] }).catch(() => null),
    client.readContract({ ...read, functionName: "decimals" }).catch(() => null),
    readText(client, address, "symbol"),
    readText(client, address, "name"),
  ]);
  if (supply === null || balance === null || decimals === null) return null;
  return { address, symbol: symbol === "" ? "?" : symbol, name: name === "" ? address : name, decimals };
}
