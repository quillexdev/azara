// What a search in the directory has found, in one sentence. A screen reader says it, because nobody
// who can't see the list would notice that it has changed.
import { isAddress } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import type { Asset } from "@azara/protocol/api";
import { shortAddress } from "@/lib/address.ts";
import { countOf } from "@/lib/format.ts";
import type { DirectoryQuery } from "./directory-query.ts";

type Found = {
  /** Null when the API is silent. */
  data: { items: readonly unknown[]; nextCursor: string | null } | null;
  /** The one whose address somebody looked for, when the list leaves it out. */
  unlisted: { address: Address } | null;
};

/** Null when the page says it already, as an error does, and on later pages, where no search ends. */
export function directoryAnswer({ q, asset, sort, cursor }: DirectoryQuery, { data, unlisted }: Found, assets: readonly Asset[]): string | null {
  if (data === null || cursor !== undefined) return null;
  if (unlisted !== null) return `The distributor ${shortAddress(unlisted.address)} isn't listed.`;
  const count = data.items.length;
  if (count === 0 && q === "" && asset === undefined) return "No distributors yet.";

  const [pay, match] = count > 1 ? ["pay", "match"] : ["pays", "matches"];
  const paying = asset === undefined ? [] : [`${pay} out ${symbolOf(asset, assets)}`];
  const matching = q === "" ? [] : [`${match} ${nameOf(q)}`];
  const subject =
    count > 0 ? `${data.nextCursor === null ? "" : "More than "}${countOf(count, "distributor")}` : asset === undefined ? "Nothing" : "No distributor";
  const words = [subject, ...(paying.length + matching.length === 2 ? ["that"] : []), ...paying, ...matching].join(" ");
  return `${words}${sort === "claimed" && count > 1 ? ", the most claimed first" : ""}.`;
}

/** Nobody wants to listen to all 42 letters of an address. */
function nameOf(q: string): string {
  const address = q.toLowerCase();
  return isAddress(address) ? shortAddress(address) : `“${q}”`;
}

/** Anybody can write any asset into a link. */
export function symbolOf(asset: Address, assets: readonly Asset[]): string {
  return assets.find(({ address }) => address === asset)?.symbol ?? "this asset";
}
