"use client";

import type { ConfigResponse } from "@azara/protocol/api";
import { createContext, use } from "react";

export type SiteState = {
  /** What GET /v1/config says. Null while the API doesn't answer. */
  config: ConfigResponse | null;
  /** Why nothing can be sent now, in words for the visitor. Null when everything is fine. */
  transactionsOff: string | null;
};

/** The shell provides it, see components/shell/shell.tsx. */
export const SiteContext = createContext<SiteState | null>(null);

export function useSite(): SiteState {
  const site = use(SiteContext);
  if (site === null) throw new Error("useSite only works inside the shell");
  return site;
}
