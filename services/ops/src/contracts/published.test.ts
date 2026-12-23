import type { Address } from "@azara/protocol";
import { describe, expect, it } from "vitest";
import { planContracts } from "./plan.ts";
import { PUBLISHED } from "./published.ts";

describe.each(["staging", "production"] as const)("the public file of %s", (name) => {
  const { environment, chainId, wallets, contracts } = PUBLISHED[name];

  it("belongs to this environment", () => {
    expect([environment, chainId]).toEqual([name, name === "production" ? 4663 : 46630]);
  });

  it("names the contracts that follow from the first transactions of the Treasury", () => {
    const planned = planContracts(name, wallets.treasury as Address).map((contract) => [contract.name, contract.address]);
    expect(contracts).toEqual(Object.fromEntries(planned));
  });

  it("has three different wallets, written in lower case", () => {
    const addresses = Object.values(wallets);
    expect(new Set(addresses).size).toBe(3);
    for (const address of addresses) expect(address).toMatch(/^0x[0-9a-f]{40}$/);
  });
});

it("shares nothing between the two environments", () => {
  const all = [PUBLISHED.staging, PUBLISHED.production].map(({ website, api, wallets, contracts }) => [website, api, ...Object.values(wallets), contracts.AzaraFactory]);
  expect(new Set(all.flat()).size).toBe(all.flat().length);
});
