import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Queries } from "@/components/shell/queries.tsx";
import { settings } from "@/lib/config.ts";

/** The way to mainnet is for the owner. Production has no such page. */
export default function LaunchLayout({ children }: { children: ReactNode }) {
  if (settings.env === "production") notFound();
  return <Queries>{children}</Queries>;
}
