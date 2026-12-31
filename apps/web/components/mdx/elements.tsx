// How the plain Markdown of content/ looks: headings, lists, tables, links and code.
import { Fragment, isValidElement } from "react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { CodeBlock } from "@/components/ui/code-block.tsx";
import { ExternalLink } from "@/components/ui/external-link.tsx";
import { Link } from "@/components/ui/link.tsx";
import { cx } from "@/lib/classes.ts";
import { opensWhileClosed } from "@/lib/gate.ts";
import { to } from "@/lib/pages.ts";
import { isClosed } from "@/lib/site.ts";

/** GFM aligns columns with a style attribute, which the CSP blocks. The class does the same. */
function alignmentOf(style: ComponentPropsWithoutRef<"td">["style"]): string {
  return style?.textAlign === "right" ? "text-right" : style?.textAlign === "center" ? "text-center" : "text-left";
}

/** The name above a block of code that has none of its own, by its language. */
const LABELS: Record<string, string> = { json: "JSON", sh: "Command", solidity: "Solidity", ts: "TypeScript" };

function Fence({ children }: { children?: ReactNode }) {
  if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) return null;
  const { className = "", children: code } = children.props;
  const language = className.replace("language-", "");
  return (
    <div className="my-6">
      <CodeBlock code={typeof code === "string" ? code.trimEnd() : ""} label={LABELS[language] ?? "Text"} />
    </div>
  );
}

/**
 * A heading leads to itself, so that somebody can send its address. The sign in front of it says so. The
 * room above and below makes it easy to hit, and moves nothing.
 */
function SelfLink({ id, children }: { id?: string | undefined; children?: ReactNode }) {
  if (id === undefined) return children;
  return (
    <a
      className="py-3 before:absolute before:-ml-6 before:font-normal before:text-line-strong lg:hover:before:content-['#'_/_''] lg:focus-visible:before:content-['#'_/_'']"
      href={`#${id}`}
    >
      {children}
    </a>
  );
}

async function TextLink({ href = "", children }: ComponentPropsWithoutRef<"a">) {
  if (href.startsWith("https://")) return <ExternalLink href={href}>{children}</ExternalLink>;
  // Until the site opens, the other pages would only lead back to the opening page.
  if ((await isClosed()) && !opensWhileClosed(href.split("#")[0] ?? "")) return children;
  // A test of the texts checks that each of these leads somewhere.
  return (
    <Link className="text-link" href={to(href)}>
      {children}
    </Link>
  );
}

/** What fits into every line, also on a phone. */
const SHORT_WORD = /^\S{1,24}$/;

/** Code breaks at its spaces. A browser would also break it after signs, and "--ledger" would lose its dashes. */
function Code({ children, ...props }: ComponentPropsWithoutRef<"code">) {
  const words = typeof children === "string" ? children.split(" ") : null;
  // Edges for every piece cost the whole paragraph its `text-wrap: pretty` in Chrome, so only code that can break has them.
  const isOnePiece = typeof children === "string" && SHORT_WORD.test(children);
  return (
    <code {...props} className={cx("rounded-control bg-line/60 px-1 py-0.5 font-mono text-[0.88em] break-words", !isOnePiece && "box-decoration-clone")}>
      {words?.map((word, index) => (
        <Fragment key={index}>
          {index > 0 && " "}
          <span className={cx(SHORT_WORD.test(word) && "whitespace-nowrap")}>{word}</span>
        </Fragment>
      )) ?? children}
    </code>
  );
}

const LIST = "my-4 max-w-measure pl-6 [&_li]:my-2 [&_li]:pl-1";
const CELL = "pr-4 last:pr-0 sm:pr-6";

export const elements = {
  h2: ({ id, children }: ComponentPropsWithoutRef<"h2">) => (
    <div className="mt-18 mb-4 max-w-measure first:mt-12">
      <h2 className="scroll-mt-6 text-28" id={id}>
        <SelfLink id={id}>{children}</SelfLink>
      </h2>
    </div>
  ),
  h3: ({ id, children }: ComponentPropsWithoutRef<"h3">) => (
    <div className="mt-12 mb-3 max-w-measure">
      <h3 className="scroll-mt-6 text-21" id={id}>
        <SelfLink id={id}>{children}</SelfLink>
      </h3>
    </div>
  ),
  p: (props: ComponentPropsWithoutRef<"p">) => <p {...props} className="my-4 max-w-measure" />,
  ul: (props: ComponentPropsWithoutRef<"ul">) => <ul {...props} className={cx(LIST, "list-disc marker:text-line-strong")} />,
  ol: (props: ComponentPropsWithoutRef<"ol">) => <ol {...props} className={cx(LIST, "list-decimal marker:text-muted marker:[font-variant-numeric:normal]")} />,
  a: TextLink,
  table: (props: ComponentPropsWithoutRef<"table">) => (
    // Whatever is hidden inside of a link would otherwise make the page wider than the screen.
    <div aria-label="Table" className="relative my-6 overflow-x-auto" role="group" tabIndex={0}>
      <table {...props} className="w-full border-collapse text-15" />
    </div>
  ),
  thead: (props: ComponentPropsWithoutRef<"thead">) => <thead {...props} className="[&_tr]:border-line-strong" />,
  tr: (props: ComponentPropsWithoutRef<"tr">) => <tr {...props} className="border-b border-line" />,
  th: ({ style, ...props }: ComponentPropsWithoutRef<"th">) => (
    <th {...props} className={cx(CELL, "py-2 align-bottom font-medium text-muted", alignmentOf(style))} scope="col" />
  ),
  td: ({ style, ...props }: ComponentPropsWithoutRef<"td">) => (
    // The first of two columns keeps its words together. With more columns, a phone needs every pixel.
    <td {...props} className={cx(CELL, "py-3 align-top first:nth-last-2:min-w-32", alignmentOf(style))} />
  ),
  code: Code,
  pre: Fence,
};
