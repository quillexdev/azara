// Every page that another page links to, in one place.
import type { Address } from "@azara/protocol";
import type { Route } from "next";

/** The type checker only knows addresses that are written out in a link. Whoever calls this vouches for them. */
export const to = (path: string) => path as Route;

export const PAGES = {
  home: to("/"),
  explore: to("/explore"),
  claim: to("/claim"),
  create: to("/create"),
  manage: to("/manage"),
  verify: to("/verify"),
  status: to("/status"),
  docs: to("/docs"),
  api: to("/docs/api"),
  security: to("/security"),
  terms: to("/terms"),
  privacy: to("/privacy"),
} as const;

export function distributorPage(address: Address): Route {
  return to(`/d/${address}`);
}

export function epochPage(address: Address, id: number): Route {
  return to(`/d/${address}/epochs/${id}`);
}

/** Opens the page that recomputes any epoch, with this one in its field. */
export function verifyPage(address: Address, id: number): Route {
  return to(`/verify?epoch=${address}/${id}`);
}

/** What its issuer can change about a distributor. */
export function managePage(address: Address): Route {
  return to(`/manage/${address}`);
}

/** Opens the claim page with the payouts of this address. */
export function claimPage(account: Address): Route {
  return to(`/claim?address=${account}`);
}
