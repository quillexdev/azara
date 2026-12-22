import type { ReactNode } from "react";
import { Queries } from "@/components/shell/queries.tsx";

export default function CreateLayout({ children }: { children: ReactNode }) {
  return <Queries>{children}</Queries>;
}
