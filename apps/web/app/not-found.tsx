import type { Metadata } from "next";
import { NotFound } from "@/components/shell/not-found.tsx";
import { Shell } from "@/components/shell/shell.tsx";

export const metadata: Metadata = { title: "Page not found" };

/** For addresses that no route knows. They have no layout of their own, so the shell comes from here. */
export default function UnknownPage() {
  return (
    <Shell>
      <NotFound />
    </Shell>
  );
}
