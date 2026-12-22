import type { ReactNode } from "react";
import { Sprig } from "./sprig.tsx";

type Props = {
  title: string;
  /** When or how something will appear here. */
  text?: ReactNode;
  action?: ReactNode;
};

/** Nothing here yet, on purpose: a bare twig with one bud. */
export function EmptyState({ title, text, action }: Props) {
  return (
    <div className="flex flex-col items-start gap-6 border-y border-line py-12 sm:flex-row sm:items-center sm:gap-12">
      <Sprig />
      <div className="grid max-w-measure justify-items-start gap-3">
        <p className="text-21 font-bold wrap-anywhere">{title}</p>
        {text !== undefined && <p className="text-muted">{text}</p>}
        {action !== undefined && <div className="mt-2">{action}</div>}
      </div>
    </div>
  );
}
