// What a link to the directory asks for. See docs/08 section 4.
import { isAddress } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import type { Route } from "next";
import { firstOf } from "@/lib/page-data.ts";
import type { SearchParams } from "@/lib/page-data.ts";
import { PAGES, to } from "@/lib/pages.ts";

export type DirectoryQuery = {
  /** Empty when nobody searched for anything. */
  q: string;
  asset: Address | undefined;
  sort: "recent" | "claimed";
  cursor: string | undefined;
};

/** The API refuses longer ones. */
export const MOST_LETTERS = 100;

/** Whatever makes no sense counts as if it weren't there. */
export function readDirectoryQuery({ q, asset, sort, cursor }: SearchParams): DirectoryQuery {
  const address = firstOf(asset)?.toLowerCase() ?? "";
  return {
    q: (firstOf(q) ?? "").trim().slice(0, MOST_LETTERS).trim(),
    asset: isAddress(address) ? address : undefined,
    sort: firstOf(sort) === "claimed" ? "claimed" : "recent",
    cursor: firstOf(cursor),
  };
}

/** The search as it stands in a link. Whatever is as usual stays out of it. */
export function directorySearch({ q, asset, sort }: Omit<DirectoryQuery, "cursor">, cursor?: string): string {
  const given = { q, asset: asset ?? "", sort: sort === "recent" ? "" : sort, cursor: cursor ?? "" };
  return new URLSearchParams(Object.entries(given).filter(([, value]) => value !== "")).toString();
}

export function directoryPage(query: Omit<DirectoryQuery, "cursor">, cursor?: string): Route {
  const search = directorySearch(query, cursor);
  return search === "" ? PAGES.explore : to(`${PAGES.explore}?${search}`);
}
