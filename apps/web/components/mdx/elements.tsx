// How the plain Markdown of content/ looks: headings, lists, tables, links and code.
import type { Route } from "next";
import Link from "next/link";
import { isValidElement } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { CodeBlock } from "@/components/ui/code-block.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { cx } from "@/lib/classes.ts";

/** GFM aligns columns with a style attribute, which the CSP blocks. The class does the same. */
function alignmentOf(style: ComponentPropsWithoutRef<"td">["style"]): string {
  return style?.textAlign === "right" ? "text-right" : style?.textAlign === "center" ? "text-center" : "text-left";
}

/** The name above a block of code that has none of its own, by its language. */
const LABELS: Record<string, string> = { json: "JSON", sh: "Command", solidity: "Solidity", ts: "TypeScript" };

function Fence({ children }: { children?: ReactNode }) {
  if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) return <pre>{children}</pre>;
  const { className = "", children: code } = children.props;
  const language = className.replace("language-", "");
  return (
    <div className="my-6">
      <CodeBlock code={typeof code === "string" ? code.trimEnd() : ""} label={LABELS[language] ?? "Text"} />
    </div>
  );
}

function TextLink({ href = "", children }: ComponentPropsWithoutRef<"a">) {
  if (href.startsWith("https://")) return <ExternalLink href={href}>{children}</ExternalLink>;
  // A test of the texts checks that each of these leads somewhere.
  return (
    <Link className="text-link" href={href as Route}>
      {children}
    </Link>
  );
}

const LIST = "my-4 pl-6 [&_li]:my-2 [&_li]:pl-1";
const CELL = "pr-6 last:pr-0";

export const elements = {
  h2: (props: ComponentPropsWithoutRef<"h2">) => <h2 {...props} className="mt-18 mb-4 scroll-mt-6 text-28 first:mt-0" />,
  h3: (props: ComponentPropsWithoutRef<"h3">) => <h3 {...props} className="mt-12 mb-3 scroll-mt-6 text-21" />,
  p: (props: ComponentPropsWithoutRef<"p">) => <p {...props} className="my-4" />,
  ul: (props: ComponentPropsWithoutRef<"ul">) => <ul {...props} className={cx(LIST, "list-disc marker:text-line-strong")} />,
  ol: (props: ComponentPropsWithoutRef<"ol">) => <ol {...props} className={cx(LIST, "list-decimal marker:text-muted")} />,
  a: TextLink,
  table: (props: ComponentPropsWithoutRef<"table">) => (
    <div aria-label="Table" className="my-6 overflow-x-auto" role="group" tabIndex={0}>
      <table {...props} className="w-full border-collapse text-15" />
    </div>
  ),
  thead: (props: ComponentPropsWithoutRef<"thead">) => <thead {...props} className="border-b border-line-strong" />,
  tr: (props: ComponentPropsWithoutRef<"tr">) => <tr {...props} className="border-b border-line" />,
  th: ({ style, ...props }: ComponentPropsWithoutRef<"th">) => (
    <th {...props} className={cx(CELL, "py-2 align-bottom font-medium text-muted", alignmentOf(style))} scope="col" />
  ),
  td: ({ style, ...props }: ComponentPropsWithoutRef<"td">) => (
    <td {...props} className={cx(CELL, "min-w-32 py-3 align-top", alignmentOf(style))} />
  ),
  code: (props: ComponentPropsWithoutRef<"code">) => (
    <code {...props} className="rounded-control bg-line/60 px-1 py-0.5 font-mono text-[0.88em] break-words" />
  ),
  pre: Fence,
};
