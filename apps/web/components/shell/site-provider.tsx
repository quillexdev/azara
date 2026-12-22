"use client";

import type { ReactNode } from "react";
import { SiteContext } from "@/lib/use-site.ts";
import type { SiteState } from "@/lib/use-site.ts";

/** Hands what the server knows to every component that asks with `useSite`. */
export function SiteProvider({ children, ...site }: SiteState & { children: ReactNode }) {
  return <SiteContext value={site}>{children}</SiteContext>;
}
