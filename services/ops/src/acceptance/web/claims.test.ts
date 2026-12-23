// In production the website gets a wallet with real money. This is what keeps it to claims.
import type { Address } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { encodeFunctionData, multicall3Abi, toHex } from "viem";
import type { Hex } from "viem";
import { expect, it } from "vitest";
import { newAddress } from "../../testing/setup.ts";
import { onlyClaims } from "./claims.ts";

const [multicall, account, distributor] = [newAddress(), newAddress(), newAddress()];
const proof = [toHex(1n, { size: 32 })];
const claim = (to: Address) => encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [1n, to, 5n, proof] });
const together = (calls: readonly Hex[]) => encodeFunctionData({
  abi: multicall3Abi, functionName: "aggregate3", args: [calls.map((callData) => ({ target: distributor, allowFailure: true, callData }))],
});

it("lets claims for the own account through as they are", () => {
  const call = { to: multicall, data: together([claim(account), claim(account)]), value: 0n };
  expect(onlyClaims(call, multicall, account)).toBe(call);
});

it("refuses everything else", () => {
  const good = together([claim(account)]);
  const elsewhere = encodeFunctionData({ abi: distributorAbi, functionName: "claimTo", args: [1n, 5n, proof, newAddress()] });
  const refuse = (call: Parameters<typeof onlyClaims>[0]) => expect(() => onlyClaims(call, multicall, account));
  refuse({ to: distributor, data: claim(account) }).toThrow(`asks for a transaction to ${distributor}`);
  refuse({ to: null, data: good }).toThrow("asks for a transaction to a new contract");
  refuse({ to: multicall, data: good, value: 1n }).toThrow("with 1 wei");
  refuse({ to: multicall }).toThrow();
  refuse({ to: multicall, data: together([claim(account), claim(newAddress())]) }).toThrow(`not for a claim of ${account}`);
  refuse({ to: multicall, data: together([claim(account), elsewhere]) }).toThrow("asks for claimTo");
  refuse({ to: multicall, data: encodeFunctionData({ abi: multicall3Abi, functionName: "getEthBalance", args: [account] }) }).toThrow("asks for getEthBalance");
});
