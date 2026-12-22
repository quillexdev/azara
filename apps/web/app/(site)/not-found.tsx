import type { Metadata } from "next";
import { NotFound } from "@/components/shell/not-found.tsx";

export const metadata: Metadata = { title: "Page not found" };

/** For pages that call `notFound()`, for example for a distributor that doesn't exist. */
export default function MissingPage() {
  return <NotFound />;
}
