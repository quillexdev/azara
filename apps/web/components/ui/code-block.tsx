"use client";

import { useCopy } from "@/lib/use-copy.ts";
import { CheckIcon, CopyIcon } from "./icons.tsx";

type Props = {
  code: string;
  /** Names the block, for example `Command` or `Raw policy`. */
  label: string;
};

/** Text to copy into a terminal or an editor. Long lines scroll inside the block, never the page. */
export function CodeBlock({ code, label }: Props) {
  const { copied, copy } = useCopy(code, true);
  return (
    <figure className="overflow-hidden rounded-panel border border-line bg-surface">
      <figcaption className="flex items-center justify-between gap-4 border-b border-line pl-4 text-15 text-muted">
        {label}
        <button
          className="flex min-h-11 items-center gap-2 px-4 font-medium text-leaf hover:bg-leaf/10"
          onClick={copy}
          type="button"
        >
          {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
      </figcaption>
      <pre
        aria-label={label}
        className="max-h-112 overflow-auto p-4 font-mono text-15 -outline-offset-2"
        role="group"
        tabIndex={0}
      >
        <code>{code}</code>
      </pre>
    </figure>
  );
}
