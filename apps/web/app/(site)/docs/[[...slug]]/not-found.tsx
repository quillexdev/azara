import type { Metadata } from "next";
import { DOCS, NotFound } from "@/components/shell/not-found.tsx";

export const metadata: Metadata = { title: "Page not found" };

export default function MissingGuide() {
  return <NotFound way={DOCS} />;
}
