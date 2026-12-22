import type { ReactNode } from "react";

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
      <svg
        aria-hidden="true"
        className="h-24 w-32 shrink-0 text-line-strong"
        fill="none"
        focusable="false"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.5"
        viewBox="0 0 128 96"
      >
        <path d="M6 92C30 84 58 66 80 40c8-9 14-16 20-22" />
        <path d="M46 72c-4-8-10-13-18-16M66 55c8 0 16 2 23 6M84 35c-4-6-9-10-15-12" />
        <path className="text-leaf" d="M100 18c-1-7 3-12 11-15 2 8-2 14-11 15Zm0 0c4-5 7-9 11-15" />
      </svg>
      <div className="grid max-w-measure justify-items-start gap-3">
        <p className="text-21 font-bold">{title}</p>
        {text !== undefined && <p className="text-muted">{text}</p>}
        {action !== undefined && <div className="mt-2">{action}</div>}
      </div>
    </div>
  );
}
