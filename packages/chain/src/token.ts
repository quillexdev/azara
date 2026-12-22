import type { Address } from "@azara/protocol";
import { decodeFunctionResult, encodeFunctionData, erc20Abi, hexToBigInt, hexToString } from "viem";
import type { Hex, PublicClient } from "viem";
import { ask } from "./strangers.ts";

export type TokenInfo = { address: Address; symbol: string; name: string; decimals: number };

const MAX_TEXT = 40;

/** Control characters and marks that change the reading direction can disguise a name. */
export function cleanText(text: string, maxLength: number): string {
  return Array.from(text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/gu, "").replace(/\s+/g, " ").trim())
    .slice(0, maxLength)
    .join("");
}

/** The number in an answer, or null when the contract gave none. */
export function decodeNumber(answer: Hex | null | undefined): bigint | null {
  return answer === null || answer === undefined || answer.length < 66 ? null : hexToBigInt(`0x${answer.slice(2, 66)}`);
}

/** A symbol or a name. Some old tokens return 32 bytes instead of a string. */
function decodeText(answer: Hex | null | undefined): string {
  if (answer === null || answer === undefined) return "";
  try {
    const text = answer.length === 66 ? hexToString(answer, { size: 32 }) : decodeFunctionResult({ abi: erc20Abi, functionName: "name", data: answer });
    return cleanText(text, MAX_TEXT);
  } catch {
    return "";
  }
}

/** What a token says about itself, or null when the address isn't an ERC-20 token. Fails only when the RPC does. */
export async function readToken(client: PublicClient, address: Address): Promise<TokenInfo | null> {
  if ((await client.getCode({ address })) === undefined) return null;
  const question = (data: Hex) => ({ to: address, data });
  const [supply, balance, decimals, symbol, name] = await ask(client, [
    question(encodeFunctionData({ abi: erc20Abi, functionName: "totalSupply" })),
    question(encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [address] })),
    question(encodeFunctionData({ abi: erc20Abi, functionName: "decimals" })),
    question(encodeFunctionData({ abi: erc20Abi, functionName: "symbol" })),
    question(encodeFunctionData({ abi: erc20Abi, functionName: "name" })),
  ]);
  const places = decodeNumber(decimals);
  if (decodeNumber(supply) === null || decodeNumber(balance) === null || places === null || places > 255n) return null;
  return { address, symbol: decodeText(symbol) || "?", name: decodeText(name) || address, decimals: Number(places) };
}
