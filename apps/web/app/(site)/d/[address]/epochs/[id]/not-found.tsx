import type { Metadata } from "next";
import { NotFound } from "@/components/shell/not-found.tsx";
import { NO_EPOCH } from "@/lib/errors.ts";

export const metadata: Metadata = { title: "Epoch not found" };

export default function MissingEpoch() {
  return (
    <NotFound
      text="The epochs of a distributor are numbered from 1. Each of them appears here as soon as the publisher has proposed it."
      title={NO_EPOCH}
    />
  );
}
