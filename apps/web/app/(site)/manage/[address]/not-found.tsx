import type { Metadata } from "next";
import { NotFound } from "@/components/shell/not-found.tsx";
import { NO_DISTRIBUTOR } from "@/lib/errors.ts";
import { PAGES } from "@/lib/pages.ts";

export const metadata: Metadata = { title: "Distributor not found" };

export default function MissingDistributor() {
  return (
    <NotFound
      text="Azara knows only the distributors that its own factory has created. Check every character of the address. A new distributor can be managed here a few seconds after it was created."
      title={NO_DISTRIBUTOR}
      way={{ href: PAGES.manage, label: "Manage" }}
    />
  );
}
