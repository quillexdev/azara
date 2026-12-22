import type { Metadata } from "next";
import { NotFound } from "@/components/shell/not-found.tsx";
import { NO_DISTRIBUTOR } from "@/lib/errors.ts";

export const metadata: Metadata = { title: "Distributor not found" };

export default function MissingDistributor() {
  return (
    <NotFound
      text="Azara knows only the distributors that its own factory has created. Check every character of the address, or search by name."
      title={NO_DISTRIBUTOR}
    />
  );
}
