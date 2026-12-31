import { tokens } from "@azara/db/schema";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Policy } from "@azara/protocol";
import type { Asset, Recipients } from "@azara/protocol/api";
import { inArray } from "drizzle-orm";
import type { ApiContext } from "./context.ts";

const ETH: Asset = { address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18 };

export type AssetNames = (address: Address) => Asset;

/** Looks up what the given assets and tokens are called. */
export async function readAssets({ config, db }: Pick<ApiContext, "config" | "db">, addresses: readonly Address[]): Promise<AssetNames> {
  const known = new Map<Address, Asset>([[ZERO_ADDRESS, ETH]]);
  for (const { address, symbol, name, decimals } of config.assets) known.set(address, { address, symbol, name, decimals });
  const others = [...new Set(addresses)].filter((address) => !known.has(address));
  if (others.length > 0) {
    const rows = await db.select().from(tokens).where(inArray(tokens.address, others));
    for (const { address, symbol, name, decimals } of rows) known.set(address, { address, symbol, name, decimals });
  }
  // The indexer usually looks up a new token within seconds.
  return (address) => known.get(address) ?? { address, symbol: "?", name: address, decimals: 0 };
}

/** The addresses that describing these policies takes. */
export function tokensIn(policies: readonly (Policy | null | undefined)[]): Address[] {
  return policies.flatMap((policy) => (policy?.mode === "holders-twab" ? [policy.token] : []));
}

export function recipientsOf(policy: Policy | null, assetOf: AssetNames): Recipients {
  if (policy === null) return { kind: "unknown" };
  return policy.mode === "fixed-split" ? { kind: "fixed", count: policy.shares.length } : { kind: "holders", token: assetOf(policy.token) };
}
